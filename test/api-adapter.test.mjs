import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {
  API_PROVIDER,
  buildOpenAIMessages,
  buildRequestBody,
  chatCompletionsUrl,
  createApiAdapter,
  listApiModels,
  modelsUrl,
  normalizeApiConfig,
} from '../lib/api-adapter.js'

async function startServer(handler) {
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8')
      let body = null
      try { body = bodyText ? JSON.parse(bodyText) : null } catch {}
      requests.push({ method: req.method, url: req.url, headers: req.headers, bodyText, body })
      handler(req, res, body)
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

function sse(res, lines) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
  for (const line of lines) res.write(line + '\n\n')
  res.end()
}

async function collect(iterable) {
  const chunks = []
  for await (const chunk of iterable) chunks.push(chunk)
  return chunks
}

test('API URLs are derived from base URLs', () => {
  assert.equal(chatCompletionsUrl('https://api.deepseek.com'), 'https://api.deepseek.com/chat/completions')
  assert.equal(chatCompletionsUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1/chat/completions')
  assert.equal(chatCompletionsUrl('http://127.0.0.1:1234/v1/chat/completions'), 'http://127.0.0.1:1234/v1/chat/completions')
  assert.equal(modelsUrl('https://api.openai.com/v1'), 'https://api.openai.com/v1/models')
  assert.equal(modelsUrl('https://api.deepseek.com/chat/completions'), 'https://api.deepseek.com/models')
  assert.throws(() => chatCompletionsUrl('ftp://example.com'), /http/)
  assert.throws(() => chatCompletionsUrl('not a url'), /valid URL/)
})

test('DSH messages are converted to Chat Completions messages', () => {
  const messages = buildOpenAIMessages([
    { role: 'system', content: [{ type: 'text', text: 'You are helpful.' }] },
    { role: 'user', content: [{ type: 'text', text: 'Fix the test' }] },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'I will inspect it.' },
        { type: 'tool-call', id: 'call_1', name: 'read_file', arguments: '{"path":"a.txt"}' },
      ],
    },
    { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: 'file body' }] },
  ])
  assert.equal(messages[0].role, 'system')
  assert.equal(messages[1].content, 'Fix the test')
  assert.equal(messages[2].content, 'I will inspect it.')
  assert.equal(messages[2].tool_calls[0].id, 'call_1')
  assert.equal(messages[2].tool_calls[0].function.name, 'read_file')
  assert.equal(messages[2].tool_calls[0].function.arguments, '{"path":"a.txt"}')
  assert.deepEqual(messages[3], { role: 'tool', tool_call_id: 'call_1', content: 'file body' })
})

test('request body includes tools and caps', () => {
  const body = buildRequestBody({
    model: 'mock-model',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    tools: [{ name: 'read_file', description: 'Read', parameters: { type: 'object', properties: {} } }],
    maxTokens: 64,
    temperature: 0,
  }, { baseURL: 'http://localhost', model: 'mock-model', maxTokens: 999 })
  assert.equal(body.model, 'mock-model')
  assert.equal(body.stream, true)
  assert.equal(body.max_tokens, 64)
  assert.equal(body.temperature, 0)
  assert.equal(body.tool_choice, 'auto')
  assert.equal(body.tools[0].type, 'function')
  assert.equal(body.tools[0].function.name, 'read_file')
})

test('SSE text streaming yields text blocks, usage, and stop finish', async () => {
  const server = await startServer((_req, res) => {
    sse(res, [
      'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"Hel"}}]}',
      'data: {"choices":[{"index":0,"delta":{"content":"lo"}}]}',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":3,"total_tokens":10,"prompt_tokens_details":{"cached_tokens":2}}}',
      'data: [DONE]',
    ])
  })
  try {
    const adapter = createApiAdapter({ getConfig: () => ({ baseURL: `${server.url}/v1`, apiKey: 'test-key', model: 'mock-model', maxTokens: 512 }) })
    const chunks = await collect(adapter.stream({
      provider: API_PROVIDER,
      model: 'mock-model',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'say hi' }] }],
      tools: [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: {} } }],
      maxTokens: 64,
    }))
    assert.ok(chunks.some(chunk => chunk.type === 'block-start' && chunk.blockType === 'text'))
    assert.deepEqual(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text), ['Hel', 'lo'])
    const textEnd = chunks.find(chunk => chunk.type === 'block-end' && chunk.block.type === 'text')
    assert.equal(textEnd.block.text, 'Hello')
    const usage = chunks.find(chunk => chunk.type === 'usage')
    assert.equal(usage.usage.inputTokens, 5)
    assert.equal(usage.usage.outputTokens, 3)
    assert.equal(usage.usage.totalTokens, 10)
    assert.equal(usage.usage.cacheReadTokens, 2)
    const finish = chunks.at(-1)
    assert.equal(finish.type, 'finish')
    assert.equal(finish.reason.kind, 'stop')

    const request = server.requests[0]
    assert.equal(request.method, 'POST')
    assert.equal(request.url, '/v1/chat/completions')
    assert.equal(request.headers.authorization, 'Bearer test-key')
    assert.match(request.headers['user-agent'], /^deepseek-harness\//)
    assert.equal(request.body.model, 'mock-model')
    assert.equal(request.body.stream, true)
    assert.equal(request.body.max_tokens, 64)
    assert.equal(request.body.tools[0].function.name, 'read_file')
  } finally {
    await server.close()
  }
})

test('SSE tool calls are assembled with id, name, and raw JSON arguments', async () => {
  const server = await startServer((_req, res) => {
    sse(res, [
      'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":null,"tool_calls":[{"index":0,"id":"call_abc","type":"function","function":{"name":"write_file","arguments":"{\\"path\\":"}}]}}]}',
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"a.txt\\",\\"content\\":\\"42\\"}"}}]}}]}',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
      'data: [DONE]',
    ])
  })
  try {
    const adapter = createApiAdapter({ getConfig: () => ({ baseURL: `${server.url}/v1`, model: 'mock-model' }) })
    const chunks = await collect(adapter.stream({
      provider: API_PROVIDER,
      model: 'mock-model',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'write' }] }],
    }))
    const start = chunks.find(chunk => chunk.type === 'block-start' && chunk.blockType === 'tool-call')
    assert.ok(start)
    const deltas = chunks.filter(chunk => chunk.type === 'tool-call-delta')
    assert.equal(deltas[0].id, 'call_abc')
    assert.equal(deltas[0].name, 'write_file')
    const blockEnd = chunks.find(chunk => chunk.type === 'block-end' && chunk.block.type === 'tool-call')
    assert.equal(blockEnd.block.id, 'call_abc')
    assert.equal(blockEnd.block.name, 'write_file')
    assert.equal(blockEnd.block.arguments, '{"path":"a.txt","content":"42"}')
    assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
  } finally {
    await server.close()
  }
})

test('non-streaming JSON responses are converted to blocks', async () => {
  const server = await startServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
    }))
  })
  try {
    const adapter = createApiAdapter({ getConfig: () => ({ baseURL: `${server.url}/v1`, model: 'mock-model' }) })
    const chunks = await collect(adapter.stream({
      provider: API_PROVIDER,
      model: 'mock-model',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    }))
    const text = chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
    assert.equal(text, 'Hi')
    assert.equal(chunks.at(-1).reason.kind, 'stop')
  } finally {
    await server.close()
  }
})

test('HTTP errors become terminal failure chunks', async () => {
  const server = await startServer((_req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'bad key' } }))
  })
  try {
    const adapter = createApiAdapter({ getConfig: () => ({ baseURL: `${server.url}/v1`, apiKey: 'bad', model: 'mock-model' }) })
    const chunks = await collect(adapter.stream({
      provider: API_PROVIDER,
      model: 'mock-model',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    }))
    const finish = chunks.at(-1)
    assert.equal(finish.type, 'finish')
    assert.equal(finish.reason.kind, 'error')
    assert.equal(finish.reason.failure.code, 'HTTP_401')
    assert.equal(finish.reason.failure.status, 401)
    assert.match(finish.reason.failure.message, /bad key/)
  } finally {
    await server.close()
  }
})

test('model listing and resolved model metadata', async () => {
  const server = await startServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      data: [
        { id: 'mock-model', name: 'Mock Model' },
        { id: 'other-model' },
        { id: 'mock-model' },
      ],
    }))
  })
  try {
    const config = { baseURL: `${server.url}/v1`, apiKey: 'key', model: 'mock-model', contextWindow: 65536, maxTokens: 2048 }
    const models = await listApiModels(config)
    assert.deepEqual(models.map(model => model.id), ['mock-model', 'other-model'])
    const adapter = createApiAdapter({ getConfig: () => config })
    assert.deepEqual(await adapter.listModels(API_PROVIDER).then(list => list.map(model => model.id)), ['mock-model'])
    const info = await adapter.resolveModel(API_PROVIDER, 'mock-model')
    assert.equal(info.provider, API_PROVIDER)
    assert.equal(info.id, 'mock-model')
    assert.equal(info.context.contextWindow, 65536)
    assert.equal(info.defaultMaxTokens, 2048)
    assert.deepEqual(info.inputModalities, ['text'])
    assert.equal(adapter.providerInfo(API_PROVIDER).id, API_PROVIDER)
    assert.equal(server.requests[0].headers.authorization, 'Bearer key')
    assert.equal(server.requests[0].url, '/v1/models')
  } finally {
    await server.close()
  }
})

test('one adapter instance resolves per-provider configs and names', async () => {
  const configs = {
    'agent-manager-api-a': {
      baseURL: 'http://127.0.0.1:1/v1', apiKey: 'key-a', model: 'model-a',
      contextWindow: 10000, maxTokens: 100,
    },
    'agent-manager-api-b': {
      baseURL: 'http://127.0.0.1:1/v1', apiKey: 'key-b', model: 'model-b',
      contextWindow: 20000, maxTokens: 200,
    },
  }
  const adapter = createApiAdapter({
    getConfig: provider => configs[provider],
    describe: provider => ({ name: provider.endsWith('-b') ? 'API · B' : 'API · A' }),
  })
  assert.equal(adapter.providerInfo('agent-manager-api-a').name, 'API · A')
  assert.equal(adapter.providerInfo('agent-manager-api-b').id, 'agent-manager-api-b')
  assert.equal(adapter.providerInfo('agent-manager-api-b').name, 'API · B')
  assert.deepEqual((await adapter.listModels('agent-manager-api-a')).map(model => model.id), ['model-a'])
  assert.deepEqual((await adapter.listModels('agent-manager-api-b')).map(model => model.id), ['model-b'])
  const infoA = await adapter.resolveModel('agent-manager-api-a', 'model-a')
  assert.equal(infoA.context.contextWindow, 10000)
  assert.equal(infoA.defaultMaxTokens, 100)
  const infoB = await adapter.resolveModel('agent-manager-api-b', 'model-b')
  assert.equal(infoB.context.contextWindow, 20000)
  assert.equal(infoB.defaultMaxTokens, 200)
  assert.equal((await adapter.listModels('unknown')).length, 0)
  await assert.rejects(() => adapter.resolveModel('unknown', 'model-x'), /not configured/)
})

test('normalizeApiConfig clamps capacities and defaults', () => {
  const config = normalizeApiConfig({ baseURL: ' https://api.example.com/v1 ', model: ' m ', contextWindow: 1, maxTokens: 999999 })
  assert.equal(config.baseURL, 'https://api.example.com/v1')
  assert.equal(config.model, 'm')
  assert.equal(config.contextWindow, 1024)
  assert.equal(config.maxTokens, 200000)
  const empty = normalizeApiConfig(null)
  assert.equal(empty.baseURL, '')
  assert.equal(empty.model, '')
  assert.equal(empty.contextWindow, 128000)
})

test('API adapter retries 429 then succeeds with exponential backoff', async () => {
  let calls = 0
  const server = await startServer((req, res) => {
    calls += 1
    if (calls === 1) {
      res.writeHead(429, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'rate limited' } }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      choices: [{ index: 0, message: { role: 'assistant', content: 'recovered' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    }))
  })
  try {
    const adapter = createApiAdapter({
      getConfig: () => ({ baseURL: `${server.url}/v1`, apiKey: 'k', model: 'm', contextWindow: 1000, maxTokens: 100 }),
      timeoutMs: 1000,
      maxRetries: 2,
      baseDelayMs: 20,
      log: () => {},
    })
    const chunks = await collect(adapter.stream({ provider: 'p', model: 'm', messages: [{ role: 'user', content: 'hi' }] }))
    const text = chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
    assert.equal(calls, 2)
    assert.equal(text, 'recovered')
    assert.ok(chunks.some(chunk => chunk.type === 'finish' && chunk.reason?.kind === 'stop'))
  } finally {
    await server.close()
  }
})
