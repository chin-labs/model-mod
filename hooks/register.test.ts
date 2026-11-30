import { test, expect, mock } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import { loopbackHost, privateAddress, windowOf } from './register.ts'

// What the compliance rules in docs/COMPLIANCE.md turn on: a model the bridge does not own always goes down the
// chain (`next`), a bridge model never does, and the mod stays inert on a config that names a subscription host or a
// Claude model ID. Each test builds its own world beneath the plugin; nothing here reaches a network.
const CONFIG_PATH = '/cfg/model-mod.json'
const LOCAL = 'gpt-6-sol'
const PROMPTS_DIR = '/cfg/default-prompts'
const baseConfig = {
  baseUrl: 'http://127.0.0.1:9999', headerFile: '/cfg/headers',
  models: [LOCAL], maxTokens: 32000, effortMode: 'none', promptsDir: PROMPTS_DIR,
}

type RunReply = { exitCode: number; stdout: string; stderr?: string; isStdoutTruncated?: boolean }
// `wait`: mock-clock milliseconds between the last stdout piece and the first stderr piece (curl's write-out comes when the transfer ends);
// `hang`: the child writes its pieces and then neither ends nor writes again until it is closed.
type SpawnReply = { stdout: string | readonly string[]; stderr?: string | readonly string[]; code: number; wait?: number; hang?: boolean }
type World = { paneSeat?: boolean; openPanes: Set<string> /* what $.ui.panes() lists */; fetchDelay?: number /* mock-clock ms the model list request takes */; listDelay?: number /* the same for config.list */; opened: string[]; closed: string[]; messages?: unknown[]; runDelay?: number; rateStarted?: boolean; system: string; killed: number; toolsList?: string[]; toolListFailsAfter?: number; toolListCalls: number /* tool.list throws from the call after this many have succeeded */; spawned: { argv: readonly string[]; input?: string; env?: Record<string, string> }[]; ran: (readonly string[])[]
  ranEnv: (Record<string, string> | undefined)[]; reached: string[]; envSet: [string, string | undefined][]; messagesRead: number; failEnvSets: number; failEnvName?: string
  // The upstream's model list (null: unreachable), what the store holds, the requests
  // `$.http.fetch` made (the authorization header is reduced to its first 6 characters).
  chooseUpstream?: boolean; autoContinue?: boolean; deviceAnswerDelay?: number; answers: (string | null)[]; questions: { question: string; header: string; labels: string[]; multiSelect: boolean; fetchedCount: number }[];
  scopes: Record<string, Record<string, unknown>>; files: Record<string, string>; writes: string[]; saved: { key: string; value: unknown }[]; registered: string[]; configValues: Record<string, string>;
  toolDescriptions: Record<string, string>; toolRegistrations?: number; httpStatus?: number; httpStatuses?: number[]; httpBody?: string; configSet?: (key: string, value: string) => { deny: string } | undefined; unloaded?: boolean /* the module that began a flow was replaced by a reload: its own `$` calls fail */;
  // What a write that changes an option does (the plugin is reloaded): 'alive' starts the plugin's session.start and the module that wrote stays usable (a hook of it is
  // still running), 'dead' unloads it (the test then calls session.start itself), unset changes nothing. `starts`: the session.start runs of 'alive'.
  onList?: () => void; onSet?: () => void /* run at the start of config.list / config.set; one may throw */; reload?: 'alive' | 'dead' | 'none'; restart?: () => Promise<unknown>; starts: Promise<unknown>[]; switchEnv: (string | undefined)[];
  models: string[] | null; store: Record<string, unknown>; fetched: { url: string; auth?: string; matchesKey: boolean }[]
  // The session's current model (`/model` runs change it), the `/model` arguments run, the rate-limit windows the last
  // response reported and the clock.
  usage?: Record<string, unknown>; agents: { name: string; model?: string }[]; current: string; modelRuns: string[]; limits: { kind: string; percentUsed: number; resetsAt?: string }[]; clock: ReturnType<typeof mock.clock> }

// Answers everything the mod reads. `reached` lists the events that fell through to the test's own bottom hooks,
// which stand for the engine (the subscription path).
// /model-mod:status shows a toast while it reads the Codex quota and never touches the status line (the test engine
// needs a handler for every $.ui call): it records both so a test can check the loading toast and that the status line,
// which holds other messages, is left as it was.
function quotaLine(on: On): { statuses: (string | undefined)[]; toasts: string[] } {
  const notes = { statuses: [] as (string | undefined)[], toasts: [] as string[] }
  on('ui.status', async (_$, e) => { notes.statuses.push(e.text); return { value: undefined } })
  on('ui.toast', async (_$, e) => { notes.toasts.push(e.text); return { value: undefined } })
  return notes
}

// The value of one row of the status layout ("  [!] webSearch      on").
const statusRow = (text: string, label: string) => new RegExp(`^\\s*(?:\\[!\\]\\s+)?${label} {2,}(.*)$`, 'm').exec(text)?.[1]

// The fixture's handlers, one installer per domain. `world` calls them in the order the handlers must be registered (a later one wraps an earlier one).
function installHttp(on: On, w: World): void {
  on('http.fetch', async (_$, e) => {
    w.fetched.push({ url: e.url, auth: e.init?.headers?.authorization?.slice(0, 6), matchesKey: e.init?.headers?.authorization?.slice(7) === KEY })
    if (w.fetchDelay) await w.clock.sleep(w.fetchDelay)
    const status = w.httpStatuses?.shift() ?? w.httpStatus
    if (status !== undefined) return { value: { status, ok: status === 200, headers: {}, text: w.httpBody ?? '{}' } }
    if (w.models === null) throw new Error('unreachable')
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ data: w.models.map(id => ({ id })) }) } }
  })
}
function installUi(on: On, w: World): void {
  // A pane is seated only when a test says so (w.paneSeat): otherwise setup asks its menus as dialogs, as in -p or a small terminal.
  on('ui.open', async (_$, e) => {
    w.opened.push(e.id)
    if (w.paneSeat === true) w.openPanes.add(e.id)
    return { value: { isPlaced: w.paneSeat === true } }
  })
  on('ui.close', async (_$, e) => {
    if (w.unloaded) return { value: undefined } // an unloaded module's close fails silently
    w.closed.push(e.id); w.openPanes.delete(e.id); return { value: undefined }
  })
  on('ui.panes', async () => ({ value: [...w.openPanes].map(id => ({ id, title: id, isShown: true, isFocused: true, isPlaced: true })) }))
}
function installStore(on: On, w: World): void {
  on('store.get', async (_$, e) => ({ value: w.store[e.key] }))
  on('store.set', async (_$, e) => { w.store[e.key] = e.value; return { value: undefined } })
}
function installFiles(on: On, w: World): void {
  on('session.cwd', async () => ({ value: '/work' }))
  on('fs.exists', async (_$, e) => ({ value: e.path in w.files }))
  on('fs.write', async (_$, e) => { w.files[e.path] = e.text; w.writes.push(e.path); return { value: undefined } })
}
function installConfig(on: On, w: World): void {
  on('config.list', async () => {
    if (w.unloaded) throw new Error('environment is unloaded')
    w.onList?.()
    if (w.listDelay) await w.clock.sleep(w.listDelay)
    return { value: [{ key: 'model', label: 'Model', kind: 'choice' as const, value: 'Default', options: ['default', 'sonnet', 'opus', 'haiku', 'best'], provider: { plugin: 'engine', tier: 'core' as const }, isLocked: false }, ...['baseUrl', 'models', 'codexAccounts', 'codexModels', 'fallbackModel', 'workerModel'].map(field => ({ key: 'model-mod.' + field, label: field,
      kind: 'text' as const, value: w.configValues[field] ?? '', provider: { plugin: 'model-mod', tier: 'user' as const }, isLocked: false }))] }
  })
  on('config.set', async (_$, e) => {
    if (w.unloaded) throw new Error('environment is unloaded')
    w.onSet?.()
    const refused = w.configSet?.(e.key, e.value)
    if (refused) return refused
    w.saved.push({ key: e.key, value: e.value })
    const field = e.key.slice(e.key.indexOf('.') + 1)
    // With w.reload the write is kept in the settings; one that changes an option reloads the plugin and w.reload says how the
    // module that wrote is left. 'none': the write is kept and nothing is reloaded.
    if (w.reload && (w.configValues[field] ?? '') !== e.value) {
      w.configValues[field] = e.value
      if (w.reload === 'dead') w.unloaded = true
      else if (w.reload === 'alive' && w.restart) w.starts.push(w.restart())
    }
    return { value: e.value }
  })
}
function installAskUserQuestion(on: On, w: World): void {
  on('tool.call', { tool: 'AskUserQuestion' }, async (_$, e) => {
    const q = e.questions[0]!
    if (q.question.startsWith('Choose an upstream.') && !w.chooseUpstream) return { result: { questions: e.questions, answers: { [q.question]: 'Compatible API server' } } }
    w.questions.push({ question: q.question, header: q.header, labels: q.options.map(o => o.label), multiSelect: q.multiSelect, fetchedCount: w.fetched.length })
    if (w.deviceAnswerDelay && q.question.startsWith('Open https://example.test/device')) {
      const delay = w.deviceAnswerDelay; w.deviceAnswerDelay = 0; await w.clock.sleep(delay)
    }
    const answer = w.autoContinue && q.question.startsWith('Open https://example.test/device') ? 'Continue (after logging in)' : w.answers.shift()
    if (answer === null || answer === undefined) return { deny: 'dismissed' }
    return { result: { questions: e.questions, answers: { [q.question]: answer } } }
  })
}
// The config file is read from the test's config; any other path goes down the chain.
function installFileRead(on: On, w: World, config: Record<string, unknown> | null): void {
  on('fs.read', async (_$, e, next) => {
    if (e.path in w.files) return { value: w.files[e.path]! }
    if (config && e.path === CONFIG_PATH) return { value: JSON.stringify(config) }
    return next(e)
  })
}
function installSession(on: On, w: World): void {
  on('session.model', async () => ({ value: w.current }))
  on('session.usage', async () => ({ value: { startedAt: 0, context: { window: 1_000_000 }, rateLimits: w.limits, ...w.usage } as never }))
  on('session.messages', async () => {
    w.messagesRead++
    return { value: (w.messages ?? [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]) as never }
  })
  on('tool.list', async () => {
    if (w.toolListFailsAfter !== undefined && w.toolListCalls++ >= w.toolListFailsAfter) throw new Error('tool list failed')
    return { value: (w.toolsList ?? []).map(name => ({ name, description: name, mcp: name !== 'ToolSearch' })) as never }
  })
  on('env.set', async (_$, e) => {
    if (w.failEnvName === e.name) { w.failEnvName = undefined; throw new Error('env write failed') }
    if (w.failEnvSets > 0) { w.failEnvSets--; throw new Error('env write failed') }
    w.envSet.push([e.name, e.value])
    return { value: undefined }
  })
  on('prompt.compose', async () => ({ sections: [{ id: 'intro', text: 'sys', scope: 'session' as const }] }))
}
function installProcesses(on: On, w: World, spawn: SpawnReply | SpawnReply[], run?: RunReply | ((argv: readonly string[], stdin?: string) => RunReply)): void {
  on('process.spawn', async function* (_$, e, next) {
    w.spawned.push({ argv: e.argv, input: e.input, env: e.env })
    const reply = Array.isArray(spawn) ? spawn[Math.min(w.spawned.length - 1, spawn.length - 1)]! : spawn
    // Closing the stream kills the child: its waits end then.
    const killed = new Promise<void>(resolve => { if (next.signal.aborted) { w.killed++; resolve() } else next.signal.addEventListener('abort', () => { w.killed++; resolve() }, { once: true }) })
    for (const text of typeof reply.stdout === 'string' ? [reply.stdout] : reply.stdout) if (text) yield { stream: 'stdout' as const, text }
    if (reply.wait) await Promise.race([w.clock.sleep(reply.wait), killed])
    for (const text of typeof reply.stderr === 'string' ? [reply.stderr] : reply.stderr ?? []) yield { stream: 'stderr' as const, text }
    if (reply.hang) await killed
    return { value: { code: reply.code, signal: null } }
  })
  on('process.run', async (_$, e) => {
    if (e.argv.includes('rate-limits') && w.runDelay) { w.rateStarted = true; await w.clock.sleep(w.runDelay) }
    w.ran.push(e.argv)
    w.ranEnv.push(e.init?.env)
    const reply: RunReply | undefined = e.argv[0] === 'uname' ? { exitCode: 0, stdout: w.system + '\n' } : typeof run === 'function' ? run(e.argv, e.init?.stdin) : run
    return { value: { exitCode: reply?.exitCode ?? 1, stdout: reply?.stdout ?? '', stderr: reply?.stderr ?? '', isStdoutTruncated: reply?.isStdoutTruncated ?? false, isStderrTruncated: false } }
  })
}
// Turn and compaction; session.start is registered right after them.
function installTurn(on: On, w: World): void {
  on('turn.step', async function* (_$, e) {
    w.reached.push('turn.step')
    return { turnId: e.turnId, index: e.index, answer: 'engine', toolUses: [], stopReason: 'end_turn',
      usage: { model: e.model, input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }
  })
  on('session.compact', async (_$, e) => { w.reached.push('session.compact'); return { skip: 'engine' } })
  on('turn.complete', async (_$, e) => ({ text: e.answer }))
  on('session.start', async (_$, e) => ({ cwd: '/work' }))
}
function installRegistrations(on: On, w: World): void {
  on('classic.PostModelSwitch', async () => ({}))
  on('command.register', async (_$, e) => { w.registered.push(e.name); return { value: { command: e.name } } })
  on('tool.register', async (_$, e) => { w.toolRegistrations = (w.toolRegistrations ?? 0) + 1; w.toolDescriptions[e.name] = e.description; return { value: { tool: e.name } } })
  on('agent.register', async (_$, e) => { w.agents.push({ name: e.name, model: e.model }); return { value: { agent: 'model-mod:' + e.name } } })
  on('command.run', async (_$, e) => {
    if (e.command === 'model') { w.switchEnv.push(w.envSet.filter(([name]) => name === 'ANTHROPIC_CUSTOM_MODEL_OPTION').at(-1)?.[1]); w.modelRuns.push(e.args); w.current = e.args; return { text: `Set model to ${e.args}` } }
    w.reached.push('command.run')
    return { text: 'engine' }
  })
}

function world(on: On, config: Record<string, unknown> | null, model: string, spawn: SpawnReply | SpawnReply[],
  run?: RunReply | ((argv: readonly string[], stdin?: string) => RunReply), env: Record<string, string> = {}): World {
  const w: World = { starts: [], openPanes: new Set(), opened: [], closed: [], system: 'Linux', killed: 0, spawned: [], ran: [], ranEnv: [], reached: [], envSet: [], messagesRead: 0, toolListCalls: 0, failEnvSets: 0,
    switchEnv: [], toolDescriptions: {}, answers: ['Keep (recommended)', 'All (recommended)'], questions: [], scopes: {}, files: {}, writes: [], saved: [], registered: [], configValues: {}, models: null, store: {}, fetched: [], current: model, agents: [], modelRuns: [], limits: [], clock: undefined as never }
  // The test engine has no plugin.root; supply prompt files explicitly instead of built-in text.
  for (const name of ['compact', 'title', 'subagent-note', 'worker']) w.files[PROMPTS_DIR + '/' + name + '.md'] = 'TEST ' + name + ' prompt\n'
  w.clock = mock.clock(on)
  mock.env(on, { HOME: '/fake-home', CLAUDE_CONFIG_DIR: '/fake-config', ...(config ? { MODEL_MOD_CONFIG: CONFIG_PATH } : {}), ...env })
  installHttp(on, w)
  installUi(on, w)
  installStore(on, w)
  installFiles(on, w)
  installConfig(on, w)
  installAskUserQuestion(on, w)
  installFileRead(on, w, config)
  installSession(on, w)
  installProcesses(on, w, spawn, run)
  installTurn(on, w)
  installRegistrations(on, w)
  return w
}


// The plugin is reloaded by a write that changes an option: see World.reload. `$.session.start` stands for the new plugin.
function reloads(w: World, $: Engine, mode: 'alive' | 'dead' | 'none'): void { w.reload = mode; w.restart = () => $.session.start({ cwd: '/work' } as never) }

// Drives a streaming step to its end: the chunks it yielded and the result it returned.
async function drain<C extends { kind: string }, R>(stream: AsyncGenerator<C, R>): Promise<{ chunks: C[]; result: R }> {
  const chunks: C[] = []
  for (;;) {
    const next = await stream.next()
    if (next.done) return { chunks, result: next.value }
    chunks.push(next.value)
  }
}

const STEP = (model: string) => ({ turnId: 't', index: 0, model, messageCount: 1 }) as never
const SSE_OK = [
  ['message_start', { message: { usage: { input_tokens: 3 } } }],
  ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'local answer' } }],
  ['content_block_stop', { index: 0 }],
  ['message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } }],
  ['message_stop', {}],
].map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')

test('a model the bridge does not own goes down the chain and nothing is spawned', async ($, on) => {
  const w = world(on, { ...baseConfig, imageModel: 'gpt-image-2' }, 'claude-sonnet-5-5', { stdout: SSE_OK, code: 0 })
  await $.session.start({ cwd: '/work' } as never)
  for (const name of ['web_search', 'web_fetch', 'generate_image', 'tool_search']) {
    expect(w.toolDescriptions[name]).toContain('Only usable while a local model is selected')
  }
  for (const [name, builtin] of [['web_search', 'WebSearch'], ['web_fetch', 'WebFetch']] as const) {
    expect(w.toolDescriptions[name]).toContain(`where it replaces the built-in ${builtin}.`)
    expect(w.toolDescriptions[name]).toContain(`With any other model use the built-in ${builtin} instead.`)
  }
  for (const name of ['generate_image', 'tool_search']) {
    const outcome = await $.tool.call({ tool: `mcp__model-mod__${name}` } as never).then(
      value => JSON.stringify(value), error => String(error instanceof Error ? error.message : error))
    expect(outcome).toContain(`${name} is only available while a local model is selected. Select a local model to use this tool.`)
  }
  const { chunks, result } = await drain($.turn.step(STEP('claude-sonnet-5-5')))
  expect(chunks).toEqual([])
  expect(result.answer).toBe('engine')
  expect(w.reached).toEqual(['turn.step'])
  expect(w.spawned).toEqual([])
  expect(w.ran).toEqual([])
})

test('generate_image: the prompt names the path and pipeline refusals reach the caller without a saved result', async ($, on) => {
  const replies: RunReply[] = [
    { exitCode: 1, stdout: 'path resolves outside the working directory\n' },
    { exitCode: 1, stdout: 'file already exists\n' },
    { exitCode: 0, stdout: '67\n' },
  ]
  const w = world(on, { ...baseConfig, imageModel: 'gpt-image-2' }, LOCAL, { stdout: '', code: 0 }, () => replies.shift()!)
  on('tool.check', { tool: 'mcp__model-mod__generate_image' }, async () => ({ decision: 'ask' as const }))
  w.answers = ['Yes', 'Yes', 'Yes']
  const paths = ['linkdir/new/image.png', 'existing.png', 'generated-images/new.png']
  const outcomes: string[] = []
  for (const path of paths) {
    outcomes.push(await $.tool.call({ tool: 'mcp__model-mod__generate_image', prompt: 'A small tree', path } as never).then(
      value => JSON.stringify(value), error => String(error instanceof Error ? error.message : error)))
  }
  expect(w.questions.map(q => q.question)).toEqual(paths.map(path => `Generate an image and save it to ${path}: "A small tree"?`))
  expect(w.ran.map(argv => argv.slice(-2))).toEqual(paths.map(path => ['/work/' + path, '/work']))
  expect(outcomes[0]).toContain('Image request failed (path resolves outside the working directory).')
  expect(outcomes[1]).toContain('Image request failed (file already exists).')
  expect(outcomes.slice(0, 2).every(outcome => !outcome.includes('Saved image'))).toBe(true)
  expect(outcomes[2]).toContain('Saved image to /work/generated-images/new.png (67 bytes, requested size 1024x1024).')
})

// What generate_image answers, exactly: a refusal is `{ deny }`, a success `{ result }`. The tests below keep each text and the
// order of the checks (arguments, then the permission verdict, then anything that runs) from changing unnoticed.
const IMAGE_CALL = 'mcp__model-mod__generate_image'
for (const [name, config] of [['no configuration', null], ['no image model', baseConfig], ['image model disabled in file', { ...baseConfig, imageModel: 'none' }]] as const) {
  test(`generate_image: ${name} is refused and nothing is asked or run`, async ($, on) => {
    const w = world(on, config, LOCAL, { stdout: '', code: 0 })
    await $.session.start({ cwd: '/work' } as never)
    expect(w.toolDescriptions.generate_image).toBeUndefined()
    expect(await $.tool.call({ tool: IMAGE_CALL, prompt: 'red dot' } as never)).toEqual({ deny: 'Image generation is not configured.' })
    expect(w.questions).toEqual([])
    expect(w.spawned).toEqual([])
    expect(w.ran.filter(argv => argv[0] === 'bash')).toEqual([])
  })
}

test('generate_image: argument rules, permission verdicts and pipeline results keep their exact text', async ($, on) => {
  let reply: RunReply = { exitCode: 0, stdout: '67\n' }
  const bodies: string[] = []
  const w = world(on, { ...baseConfig, imageModel: 'gpt-image-2' }, LOCAL, { stdout: '', code: 0 }, (argv, stdin) => {
    if (argv[0] === 'bash') bodies.push(stdin ?? '')
    return reply
  })
  let verdict: { decision: 'allow' | 'ask' | 'deny'; reason?: string } = { decision: 'ask' }
  on('tool.check', { tool: IMAGE_CALL }, async () => verdict)
  const call = (input: Record<string, unknown>) => $.tool.call({ tool: IMAGE_CALL, prompt: 'red dot', ...input } as never)
  const pipelines = () => w.ran.filter(argv => argv[0] === 'bash').length

  // Rejected before the person is asked and before anything runs.
  const PROMPT = 'prompt must be 1-4000 characters.'
  const SIZE = 'size or quality is not supported.'
  const PATH = 'path must be a relative .png path inside the working directory without "." or ".." segments.'
  const invalid: [Record<string, unknown>, string][] = [
    [{ prompt: '' }, PROMPT], [{ prompt: '   ' }, PROMPT], [{ prompt: 'x'.repeat(4001) }, PROMPT], [{ prompt: 42 }, PROMPT],
    [{ size: '2048x2048' }, SIZE], [{ quality: 'ultra' }, SIZE],
    [{ path: '/abs/x.png' }, PATH], [{ path: 'a//b.png' }, PATH], [{ path: 'x.jpg' }, PATH], [{ path: 'sp ace.png' }, PATH],
  ]
  for (const [input, text] of invalid) expect([input, await call(input)]).toEqual([input, { deny: text }])
  expect(w.questions).toEqual([])
  expect(pipelines()).toBe(0)

  // The question shows the prompt cut at 200 characters; a refusal, from the person or from the check, ends the call.
  w.answers = ['No']
  expect(await call({ prompt: 'a'.repeat(250), path: 'p.png' })).toEqual({ deny: 'The user declined this tool call.' })
  expect(w.questions.map(q => q.question)).toEqual([`Generate an image and save it to p.png: "${'a'.repeat(200)}"?`])
  verdict = { decision: 'deny', reason: 'image tools are off' }
  expect(await call({})).toEqual({ deny: 'image tools are off' })
  expect(w.questions.length).toBe(1)
  expect(pipelines()).toBe(0)

  verdict = { decision: 'allow' }
  reply = { exitCode: 1, stdout: '' }
  expect(await call({})).toEqual({ deny: 'Image request failed (no output).' })
  reply = { exitCode: 1, stdout: 'e'.repeat(150) + '\n' }
  expect(await call({})).toEqual({ deny: `Image request failed (${'e'.repeat(100)}).` })
  reply = { exitCode: 0, stdout: '67\n' }
  expect(await call({ prompt: '  red dot  ', size: '1536x1024', quality: 'high', path: 'a/b.png' })).toEqual({
    result: 'Saved image to /work/a/b.png (67 bytes, requested size 1536x1024). Open it with the Read tool to look at it.' })
  expect(JSON.parse(bodies.at(-1)!)).toEqual({ model: 'gpt-image-2', prompt: 'red dot', size: '1536x1024', quality: 'high', n: 1 })
  expect(w.questions.length).toBe(1)
})

test('a bridge model is answered by the upstream and never reaches the chain', async ($, on) => {
  const w = world(on, baseConfig, LOCAL, { stdout: SSE_OK, code: 0 })
  w.toolsList = ['ToolSearch', 'Read']
  const { chunks, result } = await drain($.turn.step(STEP(LOCAL)))
  expect(result.answer).toBe('local answer')
  expect(chunks.map(c => c.kind)).toEqual(['text', 'stop'])
  expect(w.reached).toEqual([])
  expect(w.spawned.length).toBe(1)
  const sent = w.spawned[0]!
  expect(sent.argv).toContain('http://127.0.0.1:9999/v1/messages')
  // Only the user's own header file is passed; no subscription credential is read or forwarded.
  expect(sent.argv.filter(a => a.startsWith('@') && a !== '@-')).toEqual(['@/cfg/headers'])
  expect(JSON.parse(sent.input ?? '{}').model).toBe(LOCAL)
  expect(JSON.parse(sent.input ?? '{}').tools.map((tool: { name: string }) => tool.name)).toEqual(['Read'])
})

test('turn history filters blocks and drops leading non-user messages', async ($, on) => {
  const w = world(on, baseConfig, LOCAL, { stdout: SSE_OK, code: 0 })
  w.messages = [
    { role: 'assistant', content: [{ type: 'text', text: 'discard' }] },
    { role: 'user', content: [{ type: 'thinking' }, { type: 'redacted_thinking' }, { type: 'server_tool_use' }, { type: 'web_tool_result' }, { type: 'text', text: 'keep' }] },
    { role: 'assistant', content: [{ type: 'thinking' }] },
  ]
  await drain($.turn.step(STEP(LOCAL)))
  expect(JSON.parse(w.spawned[0]!.input!).messages).toEqual([{ role: 'user', content: [{ type: 'text', text: 'keep' }] }])
})

test('API retries rejected remembered thinking without spending a retry', async ($, on) => {
  const sse = [
    ['content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: 'gAAAAfake' } }],
    ['content_block_stop', { index: 0 }],
    ['content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'api-retry', name: 'Read', input: {} } }],
    ['content_block_stop', { index: 1 }], ['message_delta', { delta: { stop_reason: 'tool_use' } }], ['message_stop', {}],
  ].map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')
  const w = world(on, baseConfig, LOCAL, [{ stdout: sse, code: 0 },
    { stdout: '{"error":{"type":"invalid_request_error"}}', stderr: 'model-mod-http:400\n', code: 22 },
    ...Array.from({ length: 3 }, () => ({ stdout: '', stderr: 'model-mod-http:503\n', code: 22 })), { stdout: SSE_OK, code: 0 }])
  await drain($.turn.step(STEP(LOCAL)))
  w.messages = [{ role: 'user', content: [{ type: 'text', text: 'hi' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'api-retry', name: 'Read', input: {} }] }]
  const result = await drain($.turn.step(STEP(LOCAL)))
  expect(result.result.answer).toBe('local answer')
  expect(JSON.parse(w.spawned[1]!.input!).messages[1].content[0].type).toBe('thinking')
  expect(JSON.parse(w.spawned[2]!.input!).messages[1].content[0].type).toBe('tool_use')
  expect(w.spawned.length).toBe(6)
  expect(w.ran.filter(argv => argv[0] === 'sleep')).toEqual([
    ['sleep', '2'], ['sleep', '3'], ['sleep', '3'],
    ['sleep', '3'], ['sleep', '3'], ['sleep', '3'], ['sleep', '3'], ['sleep', '3'],
  ])
})

test('an upstream failure ends the turn with an error text and never falls back to the chain', async ($, on) => {
  const body = JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'x' } })
  const w = world(on, baseConfig, LOCAL, { stdout: body, code: 22 })
  const stream = $.turn.step(STEP(LOCAL))
  const texts: string[] = []
  for await (const chunk of stream) if (chunk.kind === 'text') texts.push(chunk.text)
  expect(texts.join('')).toMatch(/^model-mod: HTTP error \(authentication_error\)/)
  expect(w.spawned.length).toBe(1)
  expect(w.reached).toEqual([])
})

test('502/503/504 retry without a known error type and can eventually succeed', async ($, on) => {
  const w = world(on, baseConfig, LOCAL, [
    { stdout: '{"error":{"type":"unknown_error"}}', stderr: ['\nmodel-mod-ht', 'tp:503\n'], code: 22 },
    { stdout: '', stderr: '\nmodel-mod-http:502\n', code: 22 },
    { stdout: '{"error":{"type":"unknown_error"}}', stderr: '\nmodel-mod-http:504\n', code: 22 },
    { stdout: SSE_OK, code: 0 },
  ])
  const statuses: (string | undefined)[] = []
  on('ui.status', (_$, e) => { statuses.push(e.text); return { value: undefined } })
  const { chunks, result } = await drain($.turn.step(STEP(LOCAL)))
  expect(result.answer).toBe('local answer')
  expect(chunks.map(c => c.kind)).toEqual(['text', 'stop'])
  expect(w.spawned.length).toBe(4)
  expect(w.ran.filter(argv => argv[0] === 'sleep')).toEqual([
    ['sleep', '2'], ['sleep', '3'], ['sleep', '3'],
    ['sleep', '3'], ['sleep', '3'], ['sleep', '3'], ['sleep', '3'], ['sleep', '3'],
  ])
  expect(statuses).toEqual([...[1, 2, 3].map(n => `HTTP error; retrying (${n}/3)`), undefined]) // the last line is the clear
  expect(w.reached).toEqual([])
})

test('HTTP failures stop after three retries and respect bounded Retry-After seconds', async ($, on) => {
  const reply: SpawnReply = {
    stdout: '{"error":{"type":"unknown_error","message":"untrusted message"}}',
    stderr: '\nmodel-mod-http:503\n', code: 22,
  }
  const w = world(on, baseConfig, LOCAL, reply)
  const { chunks, result } = await drain($.turn.step(STEP(LOCAL)))
  expect(w.spawned.length).toBe(4)
  expect(result.answer).toContain('model-mod: HTTP error.')
  expect(chunks.filter(c => c.kind === 'text').map(c => c.text).join('')).toBe(result.answer)
  const waited = () => w.ran.filter(argv => argv[0] === 'sleep').map(argv => Number(argv[1])).reduce((sum, delay) => sum + delay, 0)
  for (const seconds of [1, 4, 120]) {
    reply.stderr = ['\nmodel-mod-ht', 'tp:429\nmodel-mod-retry-af', `ter:${seconds}\n`]
    w.spawned.length = 0
    w.ran.length = 0
    const limited = await drain($.turn.step(STEP(LOCAL)))
    expect(w.spawned.length).toBe(seconds > 15 ? 1 : 4)
    expect(waited()).toBe(seconds > 15 ? 0 : Math.max(2, seconds) + 6 + 15)
    expect(limited.result.answer).toContain('model-mod: upstream rate limited (HTTP 429)' + (seconds > 15 ? `, retry after ${seconds}s.` : '.'))
    // Retry-After is read from the write-out; no header file is opened.
    const argv = w.spawned[0]!.argv
    expect(argv.slice(argv.indexOf('--speed-limit'), argv.indexOf('--speed-limit') + 4)).toEqual(['--speed-limit', '1', '--speed-time', '300'])
    expect(argv).not.toContain('/dev/stderr')
    expect(argv).not.toContain('-D')
    expect(argv).toContain('%{stderr}\nmodel-mod-http:%{http_code}\nmodel-mod-retry-after:%header{retry-after}\n')
  }
  // An empty value, an HTTP date or anything that is not a safe integer is no Retry-After: the plain backoff applies.
  for (const value of ['', 'Wed, 21 Oct 2026 07:28:00 GMT', '1.5', '-1', '99999999999999999999']) {
    reply.stderr = `\nmodel-mod-http:429\nmodel-mod-retry-after:${value}\n`
    w.spawned.length = 0
    w.ran.length = 0
    const limited = await drain($.turn.step(STEP(LOCAL)))
    expect(w.spawned.length).toBe(4)
    expect(waited()).toBe(2 + 6 + 15)
    expect(limited.result.answer).toContain('This model step did not finish and will not be retried automatically; check the last message and send it again if needed.')
  }
  // A large Retry-After on a 200 whose stream broke before any output does not end the turn early.
  reply.stderr = '\nmodel-mod-http:200\nmodel-mod-retry-after:999\n'
  reply.code = 18
  w.spawned.length = 0
  w.ran.length = 0
  const cut = await drain($.turn.step(STEP(LOCAL)))
  expect(w.spawned.length).toBe(4)
  expect(waited()).toBe(2 + 6 + 15)
  expect(cut.result.answer).toContain('model-mod: curl failed.')
  reply.stdout = SSE_OK
  w.spawned.length = 0
  const complete = await drain($.turn.step(STEP(LOCAL)))
  expect(complete.result.answer).toBe('local answer')
  expect(complete.chunks.map(chunk => chunk.kind)).toEqual(['text', 'stop'])
  expect(w.spawned.length).toBe(1)
  reply.stderr = '\nmodel-mod-http:500\n'
  reply.code = 22
  w.spawned.length = 0
  const httpError = await drain($.turn.step(STEP(LOCAL)))
  expect(httpError.result.answer).toContain('model-mod: HTTP error.')
  expect(w.spawned.length).toBe(1)
  // curl prints its write-out only when the transfer ends, so an SSE error event can come first. The status and Retry-After
  // behind it still count (the rest of the body is dropped); a curl that never prints them costs one bounded wait per attempt.
  const sseError = 'event: error\ndata: {"type":"error","error":{"type":"rate_limit_error","message":"untrusted message"}}\n\n'
  const stepped = async () => {
    let done = false
    const turn = drain($.turn.step(STEP(LOCAL))).finally(() => { done = true })
    while (!done) await w.clock.advance(250)
    return turn
  }
  Object.assign(reply, { stdout: [sseError, 'event: message_stop\ndata: {"type":"message_stop"}\n\n'],
    stderr: ['\nmodel-mod-http:429\n', 'model-mod-retry-after:120\n'], code: 0, wait: 1000 })
  w.spawned.length = 0
  w.ran.length = 0
  let started = w.clock.now()
  const late = await stepped()
  expect(w.spawned.length).toBe(1)
  expect(waited()).toBe(0)
  expect(w.clock.now() - started).toBeLessThan(2000)
  expect(late.result.answer).toContain('model-mod: upstream rate limited (HTTP 429) (rate_limit_error), retry after 120s.')
  delete reply.stderr
  Object.assign(reply, { wait: undefined, hang: true })
  w.spawned.length = 0
  w.ran.length = 0
  started = w.clock.now()
  const silent = await stepped()
  expect(w.spawned.length).toBe(4)
  expect(waited()).toBe(2 + 6 + 15)
  expect(w.clock.now() - started).toBeLessThan(10_000)
  expect(silent.result.answer).toContain('model-mod: HTTP error (rate_limit_error).')
  expect(w.reached).toEqual([])
})

test('transient SSE errors before output share the same retry budget and status messages', async ($, on) => {
  const w = world(on, baseConfig, LOCAL, [
    ...['overloaded_error', 'rate_limit_error', 'api_error'].map(type => ({
      stdout: `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type, message: 'untrusted message' } })}\n\n`, code: 0,
    })),
    { stdout: SSE_OK, code: 0 },
  ])
  const statuses: (string | undefined)[] = []
  on('ui.status', (_$, e) => { statuses.push(e.text); return { value: undefined } })
  const { chunks, result } = await drain($.turn.step(STEP(LOCAL)))
  expect(w.spawned.length).toBe(4)
  expect(result.answer).toBe('local answer')
  expect(chunks.map(c => c.kind)).toEqual(['text', 'stop'])
  expect(statuses).toEqual([...['overloaded_error', 'rate_limit_error', 'api_error']
    .map((type, i) => `HTTP error (${type}); retrying (${i + 1}/3)`), undefined])
  expect(w.reached).toEqual([])
})

test('a 200 answer whose stream cannot be read ends the turn without claiming an HTTP error', async ($, on) => {
  const w = world(on, baseConfig, LOCAL, { stdout: 'event: message_start\ndata: {not json\n\n', stderr: '\nmodel-mod-http:200\n', code: 0 })
  const { result } = await drain($.turn.step(STEP(LOCAL)))
  expect(result.answer).toContain('model-mod: upstream sent an unreadable response.')
  expect(w.spawned.length).toBe(1)
})

test('SSE errors after output never retry even when content and error arrive in one piece', async ($, on) => {
  const partial = 'event: content_block_delta\ndata: {"index":0,"delta":{"type":"text_delta","text":"partial"}}\n\n'
  const error = 'event: error\ndata: {"type":"error","error":{"type":"overloaded_error"}}\n\n'
  const reply: SpawnReply = { stdout: partial + error, code: 0 }
  const w = world(on, baseConfig, LOCAL, reply)
  const statuses: (string | undefined)[] = []
  on('ui.status', (_$, e) => { statuses.push(e.text); return { value: undefined } })
  for (const stdout of [partial + error, [partial, error]]) {
    reply.stdout = stdout
    const { chunks, result } = await drain($.turn.step(STEP(LOCAL)))
    expect(chunks.filter(c => c.kind === 'text').map(c => c.text)).toEqual([
      'partial', 'model-mod: HTTP error (overloaded_error). This model step did not finish and will not be retried automatically; check the last message and send it again if needed.',
    ])
    expect(result.answer).toContain('model-mod: HTTP error (overloaded_error).')
  }
  expect(w.spawned.length).toBe(2)
  expect(w.ran.filter(argv => argv[0] === 'sleep')).toEqual([])
  expect(statuses).toEqual([])
  expect(w.reached).toEqual([])
})

test('status hides remote hosts, warns about plain HTTP and reports a missing header file', async ($, on) => {
  const w = world(on, { ...baseConfig, baseUrl: 'http://upstream.example:9999' }, LOCAL, { stdout: '', code: 0 })
  const status = () => $.command.run({ command: 'model-mod:status', args: '', origin: { kind: 'composer' } } as never)
  const missing = await status()
  expect(missing.text).toContain('model-mod 0.2.12: picker=active; 2 warnings')
  expect(missing.text).toContain('[!] headerFile not found')
  expect(statusRow(missing.text, 'host')).toBe('remote')
  expect(statusRow(missing.text, 'tools')).toBe('listed')
  expect(missing.text).not.toContain('MCP without schema')
  expect(missing.text).not.toContain('upstream.example')
  expect(missing.text).toContain('[!] plain http to a non-loopback host sends the API key unencrypted')
  w.files[baseConfig.headerFile] = ''
  expect((await status()).text).not.toContain('headerFile not found')
  // `status` decides loopback by the URL-normalised host; the config is read once per test, so the forms are checked directly.
  for (const url of ['http://127.0.0.2:9999', 'http://127.1', 'http://localhost.:9999', 'http://[::1]:9999', 'http://[::ffff:127.0.0.1]:9999']) {
    expect(loopbackHost(new URL(url).hostname)).toBe(true)
  }
  for (const url of ['http://203.0.113.1:9999', 'http://[::ffff:203.0.113.1]:9999', 'http://128.0.0.1', 'http://[::ffff:128.0.0.1]', 'http://upstream.example']) {
    expect(loopbackHost(new URL(url).hostname)).toBe(false)
  }
})

test('a config that lists a Claude model ID leaves the mod inert', async ($, on) => {
  const w = world(on, { ...baseConfig, models: ['claude-sonnet-5-5'] }, 'claude-sonnet-5-5', { stdout: SSE_OK, code: 0 })
  const stream = $.turn.step(STEP('claude-sonnet-5-5'))
  for await (const _chunk of stream) { /* none expected */ }
  expect(w.reached).toEqual(['turn.step'])
  expect(w.spawned).toEqual([])
})

test('a config whose upstream is the subscription API leaves the mod inert', async ($, on) => {
  const w = world(on, { ...baseConfig, baseUrl: 'https://api.anthropic.com.' }, LOCAL, { stdout: SSE_OK, code: 0 })
  const stream = $.turn.step(STEP(LOCAL))
  for await (const _chunk of stream) { /* none expected */ }
  expect(w.reached).toEqual(['turn.step'])
  expect(w.spawned).toEqual([])
})

test('compaction of a bridge model is summarised upstream and never reaches the chain, even when that fails', async ($, on) => {
  let sent: { system: string; messages: { content: { text: string }[] }[] } | undefined
  const failed = world(on, { ...baseConfig, promptsDir: '/cfg/prompts' }, LOCAL, { stdout: '', code: 0 }, (_argv, stdin) => {
    sent = JSON.parse(stdin!)
    return { exitCode: 22, stdout: '' }
  })
  const customPath = '/cfg/prompts/compact.md'
  failed.files[customPath] = 'CUSTOM COMPACT instructions\n\n'
  const prior = 'This session is being continued from a previous conversation that ran out of context.\n\nEarly fact: COBALT_OTTER_731. Pending: read notes.txt.'
  const answer = await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: prior, toolUses: [] }] } as never)
  expect(sent?.system).toBe('CUSTOM COMPACT instructions')
  expect(sent?.messages[0]?.content[0]?.text).toContain(prior)
  expect('skip' in answer && answer.skip).toMatch(/^model-mod:/)
  failed.files[customPath] = 'edited after load'
  await $.session.compact({ trigger: 'manual', messages: [] } as never)
  expect(sent?.system).toBe('CUSTOM COMPACT instructions')
  expect('skip' in answer && answer.skip).toMatch(/^model-mod:/)
  expect(failed.reached).toEqual([])
})

for (const [name, invalid] of [['missing', undefined], ['NUL', 'bad\0prompt'], ['oversized', 'x'.repeat(8001)]] as const) {
  test(`compaction: ${name} prompt disables compaction`, async ($, on) => {
    const w = world(on, { ...baseConfig, promptsDir: '/cfg/prompts' }, LOCAL, { stdout: '', code: 0 })
    if (invalid !== undefined) w.files['/cfg/prompts/compact.md'] = invalid
    const result = await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'prior', toolUses: [] }] } as never)
    expect(result).toEqual({ skip: 'model-mod: compaction prompt file missing' })
    expect(w.reached).toEqual([])
  })
}

test('compaction of a subscription model goes down the chain', async ($, on) => {
  const w = world(on, baseConfig, 'claude-sonnet-5-5', { stdout: '', code: 0 })
  await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'hello', toolUses: [] }] } as never)
  expect(w.reached).toEqual(['session.compact'])
  expect(w.ran).toEqual([])
})

test('/context and /btw are answered locally for a bridge model and go down the chain otherwise', async ($, on) => {
  let sent: { model: string; messages: { content: { text?: string }[] }[]; tools?: unknown; system: string } | undefined
  let failed = false
  let answer = 'side answer'
  const w = world(on, baseConfig, LOCAL, { stdout: '', code: 0 }, (_argv, stdin) => {
    sent = JSON.parse(stdin!)
    return { exitCode: failed ? 22 : 0, stdout: JSON.stringify({ content: [{ type: 'text', text: answer }] }) }
  })
  const sq = (categoryName: string, isFilled: boolean, squareFullness: number) => ({ color: 'x', isFilled, categoryName, tokens: 1, percentage: 1, squareFullness })
  w.usage = { context: { window: 272000, tokens: 10, breakdown: { model: LOCAL, totalTokens: 10, rawMaxTokens: 272000, percentage: 1,
    categories: [], memoryFiles: [], mcpTools: [], gridRows: [[sq('Messages', true, 1), sq('Messages', true, 0.3), sq('Free space', false, 0)]] } } }
  const out = await $.command.run({ command: 'context', args: '', origin: { kind: 'composer' }, presentation: { layout: 'main', columns: 80 } } as never)
  expect(out.text).toMatch(/estimated locally/)
  expect(out.text).toContain('■ □ ·')
  expect(w.reached).toEqual([])
  const btw = { command: 'btw', args: 'What was said?', origin: { kind: 'composer' }, presentation: { layout: 'main', columns: 80 } } as never
  expect((await $.command.run(btw)).text).toBe('side answer')
  expect(sent?.model).toBe(LOCAL)
  expect(sent?.messages.map(message => message.content[0]?.text)).toEqual(['hi', 'What was said?'])
  expect(sent?.tools).toBeUndefined()
  expect(sent?.system).toContain('read-only context')
  expect(w.reached).toEqual([])
  expect((await $.command.run({ ...btw as object, args: ' ' } as never)).text).toBe('/btw needs a side question.')
  answer = 'model-mod: answer from the model'
  expect((await $.command.run(btw)).text).toBe(answer)
  answer = ''
  expect((await $.command.run(btw)).text).toBe('side question returned no text.')
  failed = true
  expect((await $.command.run(btw)).text).toBe('side-question request failed.')
  expect(w.reached).toEqual([])
  w.current = 'claude-sonnet-5-5'
  expect((await $.command.run(btw)).text).toBe('engine')
  expect(w.reached).toEqual(['command.run'])
})

test('/context of a subscription model goes down the chain', async ($, on) => {
  const w = world(on, baseConfig, 'claude-sonnet-5-5', { stdout: '', code: 0 })
  const out = await $.command.run({ command: 'context', args: '', origin: { kind: 'composer' }, presentation: { layout: 'main', columns: 80 } } as never)
  expect(out.text).toBe('engine')
  expect(w.reached).toEqual(['command.run'])
})

test('a workflow agent on a bridge model keeps its own history and its compaction stays upstream', async ($, on) => {
  const summary = JSON.stringify({ content: [{ type: 'text', text: 'SUMMARY' }] })
  const w = world(on, baseConfig, LOCAL, { stdout: SSE_OK, code: 0 }, { exitCode: 0, stdout: summary })
  on('agent.spawn', async () => ({ model: LOCAL, agentId: 'wf-1' }))
  await $.agent.spawn({ tool_use_id: 'u1', prompt: 'do the thing', description: 'd', subagentType: 'general-purpose',
    workflow: { runId: 'wf_1', agentIndex: 1 } } as never)
  const { result } = await drain($.turn.step({ ...(STEP(LOCAL) as object), agentId: 'wf-1' } as never))
  expect(result.answer).toBe('local answer')
  // The agent's conversation is the one the mod tracked (the prompt it was spawned with), not a session read.
  expect(JSON.parse(w.spawned[0]!.input ?? '{}').messages[0].content[0].text).toBe('do the thing')
  expect(w.messagesRead).toBe(0)
  const compacted = await $.session.compact({ trigger: 'auto', agentId: 'wf-1', messages: [] } as never)
  expect('messages' in compacted && compacted.messages?.[0]?.text).toMatch(/SUMMARY$/)
  expect(w.reached).toEqual([])
})

test('context window and small-model variables are put back when a subscription model is selected again', async ($, on) => {
  const config = { ...baseConfig, contextWindows: { [LOCAL]: 272000 }, sideModel: 'claude-haiku-5-5' }
  const w = world(on, config, LOCAL, { stdout: SSE_OK, code: 0 }, undefined, { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '500000' })
  await drain($.turn.step(STEP(LOCAL)))
  await drain($.turn.step(STEP('claude-sonnet-5-5')))
  expect(w.envSet).toEqual([
    ['CLAUDE_CODE_MAX_CONTEXT_TOKENS', '272000'], ['ANTHROPIC_SMALL_FAST_MODEL', 'claude-haiku-5-5'],
    ['CLAUDE_CODE_MAX_CONTEXT_TOKENS', '500000'], ['ANTHROPIC_SMALL_FAST_MODEL', undefined],
  ])
})

test('overlapping steps on a bridge model never take the applied window for the original', async ($, on) => {
  const config = { ...baseConfig, contextWindows: { [LOCAL]: 272000 }, sideModel: 'claude-haiku-5-5' }
  const w = world(on, config, LOCAL, { stdout: SSE_OK, code: 0 }, undefined, { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '500000' })
  await Promise.all([drain($.turn.step(STEP(LOCAL))), drain($.turn.step(STEP(LOCAL))), drain($.turn.step(STEP(LOCAL)))])
  await drain($.turn.step(STEP('claude-sonnet-5-5')))
  expect(w.envSet).toEqual([
    ['CLAUDE_CODE_MAX_CONTEXT_TOKENS', '272000'], ['ANTHROPIC_SMALL_FAST_MODEL', 'claude-haiku-5-5'],
    ['CLAUDE_CODE_MAX_CONTEXT_TOKENS', '500000'], ['ANTHROPIC_SMALL_FAST_MODEL', undefined],
  ])
})

test('an environment write that failed is retried by the next step instead of being recorded as applied', async ($, on) => {
  const config = { ...baseConfig, contextWindows: { [LOCAL]: 272000 }, sideModel: 'claude-haiku-5-5' }
  const w = world(on, config, LOCAL, { stdout: SSE_OK, code: 0 })
  w.failEnvSets = 1
  await drain($.turn.step(STEP(LOCAL)))
  await drain($.turn.step(STEP(LOCAL)))
  expect(w.envSet).toEqual([['CLAUDE_CODE_MAX_CONTEXT_TOKENS', '272000'], ['ANTHROPIC_SMALL_FAST_MODEL', 'claude-haiku-5-5']])
})

test('a half-applied environment is completed and restored when the subscription model comes back', async ($, on) => {
  const config = { ...baseConfig, contextWindows: { [LOCAL]: 272000 }, sideModel: 'claude-haiku-5-5' }
  const w = world(on, config, LOCAL, { stdout: SSE_OK, code: 0 }, undefined, { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '500000' })
  await drain($.turn.step(STEP(LOCAL)))
  await drain($.turn.step(STEP('claude-sonnet-5-5')))
  w.envSet.length = 0
  // second bridge selection: the window write succeeds, the side-model write throws
  w.failEnvName = 'ANTHROPIC_SMALL_FAST_MODEL'
  await drain($.turn.step(STEP(LOCAL)))
  await drain($.turn.step(STEP('claude-sonnet-5-5')))
  const last = (name: string) => w.envSet.filter(([n]) => n === name).at(-1)
  expect(last('CLAUDE_CODE_MAX_CONTEXT_TOKENS')).toEqual(['CLAUDE_CODE_MAX_CONTEXT_TOKENS', '500000'])
  expect(last('ANTHROPIC_SMALL_FAST_MODEL')?.[1]).toBeUndefined()
})

// The plugin's own options (`claude plugin install --config`), the form a user of the published plugin has.
const KEY = 'sk-test-0123456789abcdef'
const OPTIONS = { baseUrl: 'http://127.0.0.1:9999', apiKey: KEY, promptsDir: PROMPTS_DIR }

test('doctor: rejected API key is explained without exposing it', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  w.httpStatus = 401
  const result = await $.command.run({ command: 'model-mod:doctor', args: '', origin: { kind: 'composer' } } as never)
  expect(result.text).toContain('API key was rejected')
  expect(result.text).not.toContain(KEY)
  w.httpStatus = 404
  const missing = await $.command.run({ command: 'model-mod:doctor', args: '', origin: { kind: 'composer' } } as never)
  expect(missing.text).toContain('[!]  API models list')
})

test('setup, status and doctor: invalid key without another upstream is explained', { options: { ...OPTIONS, apiKey: 'bad key' } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  for (const command of ['model-mod:setup', 'model-mod:status', 'model-mod:doctor']) {
    const text = (await $.command.run({ command, args: '', origin: { kind: 'composer' } } as never)).text ?? ''
    expect(text.replace(/\s+/g, ' ')).toContain(command === 'model-mod:doctor'
      ? 'The apiKey option holds characters that cannot be used.'
      : 'Invalid apiKey. Enter the raw API key without spaces or an authorization prefix')
    if (command === 'model-mod:doctor') expect(text.replace(/\s+/g, ' ')).toContain('Re-enter the key in /plugin → model-mod configure.')
    expect(text).not.toContain('bad key')
  }
  expect(w.fetched).toEqual([])
})

test('doctor: explicit models make an unsupported list informational', { options: { ...OPTIONS, models: LOCAL } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  w.httpStatus = 404
  const text = (await $.command.run({ command: 'model-mod:doctor', args: '', origin: { kind: 'composer' } } as never)).text
  expect(text).toContain('[--]  models list not supported by this server; using the models you')
  expect(text).toContain('no problems found')
})

test('doctor: healthy API reports no problems', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  w.models = [LOCAL]
  const result = await $.command.run({ command: 'model-mod:doctor', args: '', origin: { kind: 'composer' } } as never)
  expect(result.text).toContain('no problems found')
})

test('options: the key never enters an argument vector, models come from the upstream and the store keeps them', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: SSE_OK, code: 0 }, { exitCode: 22, stdout: '' })
  w.models = [LOCAL, 'gpt-image-2', 'claude-sonnet-5-5', KEY]
  const setup = await $.command.run({ command: 'model-mod:setup', args: '', origin: { kind: 'composer' }, presentation: { layout: 'main', columns: 80 } } as never)
  // Setup reports chat models without a settings paste block.
  expect(setup.text).toContain('1 local models selected')
  expect(setup.text).not.toMatch(/gpt-image|claude-sonnet/)
  expect(setup.text).not.toContain(KEY)
  const { result } = await drain($.turn.step(STEP(LOCAL)))
  expect(result.answer).toBe('local answer')
  expect(w.reached).toEqual([])
  expect(w.fetched).toEqual([{ url: 'http://127.0.0.1:9999/v1/models', auth: 'Bearer', matchesKey: true }])
  expect(w.store.models).toEqual([LOCAL])
  const sent = w.spawned[0]!
  expect(sent.argv.some(a => a.includes(KEY))).toBe(false)
  expect(sent.env).toEqual({ MODEL_MOD_KEY: KEY })
  // URL globbing is off, so a base URL is one request to one host
  expect(sent.argv[2]).toContain('curl -g ')
  // the run-to-completion calls (compaction here; web search, title and image use the same helper) do the same
  await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'hello', toolUses: [] }] } as never)
  expect(w.ran.length).toBe(1)
  expect(w.ran[0]!.some(a => a.includes(KEY))).toBe(false)
  expect(w.ranEnv[0]).toEqual({ MODEL_MOD_KEY: KEY })
  // a subscription model still goes down the chain
  const other = await drain($.turn.step(STEP('claude-sonnet-5-5')))
  expect(other.result.answer).toBe('engine')
  expect(w.spawned.length).toBe(1)
})

// maxTokens, contextWindow and fallbackPercent are written by hand in the settings file: a quoted number is read as that number.
for (const [maxTokens, expected] of [['16000', 16000], ['lots', 32000]] as const) {
  test(`options: maxTokens ${JSON.stringify(maxTokens)} is sent as ${expected}`, { options: { ...OPTIONS, maxTokens } }, async ($, on) => {
    const w = world(on, null, LOCAL, { stdout: SSE_OK, code: 0 }, { exitCode: 22, stdout: '' })
    w.store.models = [LOCAL]
    await drain($.turn.step(STEP(LOCAL)))
    expect(JSON.parse(w.spawned[0]!.input ?? '{}').max_tokens).toBe(expected)
  })
}

for (const [value, expectedOn] of [
  [false, false],
  ['false', false],
  ['off', false],
  [undefined, true],
] as const) {
  test(`options: localContext ${JSON.stringify(value)} -> ${expectedOn ? 'local' : 'engine'}`, { options: { ...OPTIONS, models: LOCAL, ...(value !== undefined ? { localContext: value } : {}) } }, async ($, on) => {
    const w = world(on, null, LOCAL, { stdout: '', code: 0 })
    const out = await $.command.run({ command: 'context', args: '', origin: { kind: 'composer' }, presentation: { layout: 'main', columns: 80 } } as never)
    if (expectedOn) {
      expect(out.text).toMatch(/estimated locally/)
      expect(w.reached).toEqual([])
    } else {
      expect(out.text).toBe('engine')
      expect(w.reached).toEqual(['command.run'])
    }
  })
}

test('options: with the upstream down the cached list still keeps its turns off the chain', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, 'gpt-cached', { stdout: SSE_OK, code: 0 })
  w.store.models = ['gpt-cached', 'claude-x']
  const { result } = await drain($.turn.step(STEP('gpt-cached')))
  expect(result.answer).toBe('local answer')
  expect(w.reached).toEqual([])
  // models not cached by this mod, and Claude IDs, are not owned
  for (const model of ['gpt-foreign', 'claude-x']) await drain($.turn.step(STEP(model)))
  expect(w.reached).toEqual(['turn.step', 'turn.step'])
})

for (const [name, options] of [
  ['no key', { baseUrl: 'http://127.0.0.1:9999' }],
  ['a key with a character that could end a curl config line', { apiKey: 'sk-"quoted' }],
  ['the subscription API as upstream', { apiKey: KEY, baseUrl: 'https://api.anthropic.com' }],
  ['a Claude model ID in the allowlist', { apiKey: KEY, models: 'gpt-a, claude-sonnet-5-5' }],
  ['a key with surrounding whitespace (it is refused, not trimmed)', { apiKey: ' sk-safe ' }],
  ['a key with a trailing newline', { apiKey: 'sk-safe\n' }],
  ['a base URL that curl would expand into two hosts', { apiKey: KEY, baseUrl: 'http://{127.0.0.1,api.anthropic.com}:9999' }],
] as const) {
  test(`options: ${name} leaves the mod inert`, { options }, async ($, on) => {
    const w = world(on, null, LOCAL, { stdout: SSE_OK, code: 0 })
    w.models = [LOCAL]
    w.store.models = [LOCAL]
    await drain($.turn.step(STEP(LOCAL)))
    expect(w.reached).toEqual(['turn.step'])
    expect(w.spawned).toEqual([])
    expect(w.fetched).toEqual([])
  })
}

test('options: an unusable key does not fall back to the configuration file', { options: { apiKey: 'sk-"quoted' } }, async ($, on) => {
  const w = world(on, baseConfig, LOCAL, { stdout: SSE_OK, code: 0 })
  await drain($.turn.step(STEP(LOCAL)))
  expect(w.reached).toEqual(['turn.step'])
  expect(w.spawned).toEqual([])
})

test('options: with an allowlist only the allowlist is answered and the other known models are refused here', { options: { ...OPTIONS, models: 'gpt-a' } }, async ($, on) => {
  const w = world(on, null, 'gpt-a', { stdout: SSE_OK, code: 0 })
  w.store.models = ['gpt-b', 'gpt-a']
  expect((await drain($.turn.step(STEP('gpt-a')))).result.answer).toBe('local answer')
  expect((await drain($.turn.step(STEP('gpt-b')))).result.answer).toContain('not in the allowlist')
  expect(w.reached).toEqual([])
  expect(w.spawned.length).toBe(1)
})

test('options: the store keeps every model the bridge has owned, not only the latest listing', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: SSE_OK, code: 0 })
  w.store.models = ['gpt-old']
  w.models = [LOCAL]
  await $.command.run({ command: 'model-mod:setup', args: '', origin: { kind: 'composer' }, presentation: { layout: 'main', columns: 80 } } as never)
  expect(w.store.models).toEqual(['gpt-old', LOCAL])
})

test('options: startup keeps the ownership cache and writes no settings file with a saved subset', { options: { ...OPTIONS, models: 'gpt-old,gpt-kept' } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  w.models = ['gpt-kept', 'gpt-new']; w.store.models = ['gpt-old']
  await $.session.start({ cwd: '/work' } as never)
  expect(w.store.models).toEqual(['gpt-old'])
  expect(w.saved).toEqual([]); expect(w.writes).toEqual([])
})

test('options: an error body that echoes the key never reaches the conversation', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: SSE_OK, code: 0 },
    { exitCode: 22, stdout: `{"error":{"message":"Invalid API key: ${KEY}"}}` })
  w.store.models = [LOCAL]
  on('tool.check', async () => ({ decision: 'allow' as const }))
  const outcome = await $.tool.call({ tool: 'mcp__model-mod__web_search', query: 'anything' } as never).then(
    value => JSON.stringify(value), error => String(error instanceof Error ? error.message : error))
  expect(outcome).toContain('Search request failed')
  expect(outcome).not.toContain(KEY)
  expect(w.ranEnv[0]).toEqual({ MODEL_MOD_KEY: KEY })
})

test('options: a successful search reply that carries the key is masked too', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: SSE_OK, code: 0 },
    { exitCode: 0, stdout: JSON.stringify({ content: [{ type: 'text', text: `result ${KEY} and %73${encodeURIComponent(KEY).slice(1)} in C:\\repo\\test.ts and /\\bword\\b/` },
      { type: 'web_search_tool_result', content: [{ title: `t ${KEY}`, url: `https://example.org/?k=${KEY}` }] }] }) })
  w.store.models = [LOCAL]
  on('tool.check', async () => ({ decision: 'allow' as const }))
  const outcome = await $.tool.call({ tool: 'mcp__model-mod__web_search', query: 'anything' } as never).then(
    value => JSON.stringify(value), error => String(error instanceof Error ? error.message : error))
  expect(outcome).toContain('[key]')
  expect(outcome).not.toContain(KEY)
  expect(outcome).not.toContain('0123456789abcdef')
  // Text that is already parsed JSON is not decoded a second time: a literal `\t` or `\b` stays a backslash pair.
  expect(outcome).toContain(JSON.stringify('C:\\repo\\test.ts and /\\bword\\b/').slice(1, -1))
  const requests = w.ran.length
  w.current = 'claude-opus-5-5'
  const refused = await $.tool.call({ tool: 'mcp__model-mod__web_search', query: 'anything' } as never).then(
    value => JSON.stringify(value), error => String(error instanceof Error ? error.message : error))
  expect(refused).toContain('web_search is only available while a local model is selected. With this model, use the built-in WebSearch tool instead.')
  expect(w.ran.length).toBe(requests)
})

// Automatic switch to the fallback model when the subscription's limit is reached.
const FALLBACK_OPTIONS = { ...OPTIONS, fallbackModel: 'gpt-fb' }
const END = { answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' as const }
const HOUR = 3_600_000
const fbWorld = (on: On, model = 'claude-sonnet-5-5', percent = 100) => {
  const w = world(on, null, model, { stdout: SSE_OK, code: 0 })
  w.store.models = [LOCAL, 'gpt-fb']
  w.limits = [{ kind: 'five_hour', percentUsed: percent, resetsAt: new Date(HOUR).toISOString() }]
  return w
}

test('fallback: nothing happens while the window is not used up, no fallback is set or the window has reset', { options: FALLBACK_OPTIONS }, async ($, on) => {
  const w = fbWorld(on, 'claude-sonnet-5-5', 99)
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual([])
  w.limits = [{ kind: 'five_hour', percentUsed: 100, resetsAt: new Date(HOUR).toISOString() }]
  await w.clock.set(2 * HOUR)
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual([])
})

test('fallback: a quoted fallbackPercent is read as a number', { options: { ...FALLBACK_OPTIONS, fallbackPercent: '80' } }, async ($, on) => {
  const w = fbWorld(on, 'claude-sonnet-5-5', 85)
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual(['gpt-fb'])
})

test('fallback: off when no fallback model is set, and a subscription turn still goes down the chain', { options: OPTIONS }, async ($, on) => {
  const w = fbWorld(on)
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual([])
  expect((await drain($.turn.step(STEP('claude-sonnet-5-5')))).result.answer).toBe('engine')
})

test('fallback: a used-up window switches the session to the fallback model, which then runs locally, and back after the reset',
  { options: FALLBACK_OPTIONS }, async ($, on) => {
  const w = fbWorld(on)
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual(['gpt-fb'])
  expect(w.current).toBe('gpt-fb')
  // the local window and side model are applied with the switch (not left to the model-switch event)
  expect(w.envSet).toContainEqual(['CLAUDE_CODE_MAX_CONTEXT_TOKENS', '272000'])
  expect(w.envSet).toContainEqual(['ANTHROPIC_SMALL_FAST_MODEL', 'claude-haiku-5-5'])
  w.envSet.length = 0
  expect((await drain($.turn.step(STEP('gpt-fb')))).result.answer).toBe('local answer')
  expect(w.reached).toEqual([])
  // still limited: the next turn changes nothing
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual(['gpt-fb'])
  // reset: back to the model the session came from
  await w.clock.set(HOUR + 1)
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual(['gpt-fb', 'claude-sonnet-5-5'])
  expect(w.current).toBe('claude-sonnet-5-5')
  expect(w.envSet).toContainEqual(['CLAUDE_CODE_MAX_CONTEXT_TOKENS', undefined])
  await $.turn.complete(END)
  expect(w.modelRuns.length).toBe(2)
})

test('fallback: a model chosen by hand is left alone, before and after the switch', { options: FALLBACK_OPTIONS }, async ($, on) => {
  const w = fbWorld(on, LOCAL)
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual([])
  w.current = 'claude-opus-5-5'
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual(['gpt-fb'])
  // the person goes back to a subscription model by hand: the switch is theirs, nothing is switched back
  w.current = 'claude-haiku-5-5'
  w.limits = []
  await w.clock.set(HOUR + 1)
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual(['gpt-fb'])
  expect(w.current).toBe('claude-haiku-5-5')
})

test('fallback: env is set before switching', { options: FALLBACK_OPTIONS }, async ($, on) => {
  const w = fbWorld(on)
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual(['gpt-fb'])
  expect(w.switchEnv).toEqual(['gpt-fb'])
})

test('fallback: a Claude ID is ignored', { options: { ...OPTIONS, fallbackModel: 'claude-opus-5-5' } }, async ($, on) => {
  const w = fbWorld(on)
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual([])
})

test('fallback: a model outside the allowlist is ignored', { options: { ...OPTIONS, models: 'gpt-a', fallbackModel: 'gpt-fb' } }, async ($, on) => {
  const w = fbWorld(on)
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual([])
})

test('worker: the local-worker agent type exists only when a worker or fallback model is set, and runs on that model',
  { options: { ...OPTIONS, workerModel: 'gpt-w', fallbackModel: 'gpt-fb' } }, async ($, on) => {
  const w = fbWorld(on)
  await $.session.start({ cwd: '/work' } as never)
  expect(w.agents).toEqual([{ name: 'local-worker', model: 'gpt-w' }])
})

test('worker: the fallback model is the worker model when none is set', { options: FALLBACK_OPTIONS }, async ($, on) => {
  const w = fbWorld(on)
  await $.session.start({ cwd: '/work' } as never)
  expect(w.agents).toEqual([{ name: 'local-worker', model: 'gpt-fb' }])
})

test('worker: no agent type without either model, and none for a Claude ID', { options: { ...OPTIONS, workerModel: 'claude-opus-5-5' } }, async ($, on) => {
  const w = fbWorld(on)
  await $.session.start({ cwd: '/work' } as never)
  expect(w.agents).toEqual([])
})

test('options: a key echoed with JSON escapes, percent encoding or base64 is still masked', { options: { ...OPTIONS, apiKey: 'token/secret+token???' } }, async ($, on) => {
  const key = 'token/secret+token???'
  let stdout = '{"error":"bad key token\\/secret+token??? \\u0074oken/secret+token??? \\u005ctoken/secret+token???"}'
  const w = world(on, null, LOCAL, { stdout: SSE_OK, code: 0 },
    () => ({ exitCode: 22, stdout }))
  w.store.models = [LOCAL]
  on('tool.check', async () => ({ decision: 'allow' as const }))
  const outcome = await $.tool.call({ tool: 'mcp__model-mod__web_search', query: 'anything' } as never).then(
    value => JSON.stringify(value), error => String(error instanceof Error ? error.message : error))
  expect(outcome).toContain('Search request failed')
  expect(outcome).not.toContain('secret+token')
  const percent = encodeURIComponent(key)
  // Canonical, lower-case hex, mixed hex case, and a partly percent-encoded form (a letter written as %74).
  const echoes = [percent, percent.replace(/%[0-9A-F]{2}/g, hex => hex.toLowerCase()), 'token%2fsecret%2Btoken%3F%3F%3F', '%74oken%2Fsecret%2Btoken%3F%3F%3F']
  for (let offset = 0; offset < 3; offset++) {
    const encoded = btoa('x'.repeat(offset) + key + 'suffix')
    echoes.push(encoded, encoded.replace(/\+/g, '-').replace(/\//g, '_'))
  }
  const maskedEchoes: string[] = []
  for (const echo of echoes) {
    stdout = JSON.stringify({ error: echo })
    const masked = await $.tool.call({ tool: 'mcp__model-mod__web_search', query: 'anything' } as never).then(
      value => JSON.stringify(value), error => String(error instanceof Error ? error.message : error))
    maskedEchoes.push(masked)
  }
  // Check every encoding together: with the old scrub every entry is false (not hidden by truncation).
  expect(maskedEchoes.map(masked => masked.includes('[key]'))).toEqual(echoes.map(() => true))
  for (let i = 0; i < echoes.length; i++) {
    expect(maskedEchoes[i]).toContain('Search request failed')
    expect(maskedEchoes[i]).not.toContain(echoes[i]!)
  }
})

const fetchOutcome = ($: Engine, url: string) => $.tool.call({ tool: 'mcp__model-mod__web_fetch', url } as never).then(
  value => JSON.stringify(value), error => String(error instanceof Error ? error.message : error))
const PRIVATE_FETCH = 'web_fetch does not fetch local or private addresses; use Bash for those.'
const PUBLIC_IP = '93.184.216.34'
test('web_fetch: private hosts and IP literals (including URL-normalised forms) and option-shaped hosts are refused directly', async ($, on) => {
  const w = world(on, baseConfig, LOCAL, { stdout: '', code: 0 })
  on('tool.check', async () => ({ decision: 'allow' as const }))
  for (const host of ['0x7f.1', '2130706433', '100.64.0.1', '224.0.0.1', '[::1]', '[::ffff:192.168.1.2]', 'localhost.', 'x.local.', 'x.localhost']) {
    expect(await fetchOutcome($, `http://${host}/`)).toContain(PRIVATE_FETCH)
  }
  expect(await fetchOutcome($, 'http://-flushcache/')).toContain('The host could not be resolved.')
  expect(w.ran).toEqual([])
  // A public name that merely contains "localhost" passes the private-host check and reaches the (mocked, failing) resolver.
  expect(await fetchOutcome($, 'http://notlocalhost.example/')).toContain('The host could not be resolved.')
  expect(w.ran).toEqual([['uname', '-s'], ['getent', 'ahosts', 'notlocalhost.example']])
  w.ran.length = 0
  w.current = 'claude-opus-5-5'
  expect(await fetchOutcome($, 'https://example.com/page')).toContain(
    'web_fetch is only available while a local model is selected. With this model, use the built-in WebFetch tool instead.')
  expect(w.ran).toEqual([])
})

for (const system of ['Linux', 'Darwin']) {
  const mac = system === 'Darwin'
  const resolver = mac ? 'dscacheutil' : 'getent'
  const hostIndex = mac ? 5 : 2
  const dnsCommand = (host: string) => mac ? ['dscacheutil', '-q', 'host', '-a', 'name', host] : ['getent', 'ahosts', host]
  const dnsAnswer = (address: string) => mac ?
    `name: canonical.example\nalias: example.com other.example \n${address.includes(':') ? 'ipv6_address' : 'ip_address'}: ${address}\n\n` :
    `${address} STREAM example.com\n${address} DGRAM\n${address} RAW\n`

  test(`web_fetch (${system}): any private DNS answer is refused before curl runs`, async ($, on) => {
    let addresses: string[] = []
    const w = world(on, baseConfig, LOCAL, { stdout: '', code: 0 },
      () => ({ exitCode: 0, stdout: addresses.map(dnsAnswer).join('') }))
    w.system = system
    on('tool.check', async () => ({ decision: 'allow' as const }))
    for (const address of ['10.2.3.4', '192.168.1.2', '127.0.0.2', '172.16.1.2', '169.254.1.2', '0.0.0.0',
      '100.64.0.1', '100.127.255.254', '224.0.0.1', '::', '::1', 'fe80::2', 'febf::1', 'fec0::1', 'feff::1', 'fc00::1', 'fd12::1', 'ff02::1',
      '::ffff:10.2.3.4', '::ffff:127.0.0.1', '::ffff:c0a8:102', '::ffff:100.64.0.1',
      '::7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::1',
      '::ffff:0:a02:304', '::ffff:0:7f00:1', '64:ff9b:1::7f00:1', '64:ff9b:1::5db8:d822', '::5efe:a02:304', '::5efe:c0a8:102']) {
      for (const position of [0, 1, 2]) {
        addresses = [PUBLIC_IP, PUBLIC_IP]
        addresses.splice(position, 0, address)
        expect(await fetchOutcome($, 'https://example.com/page')).toContain(PRIVATE_FETCH)
        expect(w.ran[w.ran.length - 1]).toEqual(dnsCommand('example.com'))
      }
    }
    expect(w.ran.every(argv => argv[0] === 'uname' || argv[0] === resolver)).toBe(true)
  })

  for (const [location, hosts, message] of [['http://127.0.0.1:9999/private', ['example.com'], PRIVATE_FETCH],
    ['http://private.example/private', ['example.com', 'private.example'], PRIVATE_FETCH],
    ['http://-flushcache/', ['example.com'], 'The host could not be resolved.']] as const) {
    test(`web_fetch (${system}): a redirect to ${location} is refused`, async ($, on) => {
      const w = world(on, baseConfig, LOCAL, { stdout: '', code: 0 }, argv => ({ exitCode: 0,
        stdout: argv[0] === resolver ? dnsAnswer(argv[hostIndex] === 'private.example' ? '192.168.1.2' : PUBLIC_IP) :
          `HTTP/1.1 302 Found\r\nLocation: ${location}\r\n\r\nredirect body` }))
      w.system = system
      on('tool.check', async () => ({ decision: 'allow' as const }))
      expect(await fetchOutcome($, 'https://example.com/start')).toContain(message)
      expect(w.ran.filter(argv => argv[0] === 'curl').length).toBe(1)
      expect(w.ran.filter(argv => argv[0] === resolver)).toEqual(hosts.map(dnsCommand))
    })
  }

  test(`web_fetch (${system}): redirect permissions apply to each URL`, async ($, on) => {
    const start = 'https://example.com/start'
    const same = 'https://example.com/next'
    const other = 'https://other.example/next'
    let destination = same
    let denied = ''
    const checked: unknown[] = []
    const w = world(on, baseConfig, LOCAL, { stdout: '', code: 0 }, argv => ({ exitCode: 0,
      stdout: argv[0] === resolver ? dnsAnswer(PUBLIC_IP) : argv.at(-1) === start ?
        `HTTP/1.1 302 Found\r\nLocation: ${destination}\r\n\r\n` : 'HTTP/1.1 200 OK\r\n\r\nPublic page' }))
    w.system = system
    on('tool.check', { tool: 'mcp__model-mod__web_fetch' }, async (_$, e) => {
      const url = (e.input as { url: string }).url
      checked.push(url)
      return url === denied ? { decision: 'deny' as const, reason: 'Destination denied.' } : { decision: 'ask' as const }
    })
    for (const [target, blocked, answers, result, fetched] of [
      [same, '', ['Yes'], 'Public page', [start, same]],
      [same, same, ['Yes'], 'Destination denied.', [start]],
      [other, other, ['Yes'], 'Destination denied.', [start]],
      [other, '', ['Yes', 'No'], 'The user declined', [start]],
    ] as const) {
      destination = target
      denied = blocked
      w.answers = [...answers]
      w.questions.length = w.ran.length = checked.length = 0
      expect(await fetchOutcome($, start)).toContain(result)
      expect(checked).toEqual([start, target])
      expect(w.questions.map(q => q.question)).toEqual(answers.length === 2 ? [`Fetch ${start}?`, `Fetch ${target}?`] : [`Fetch ${start}?`])
      expect(w.ran.filter(argv => argv[0] === 'curl').map(argv => argv.at(-1))).toEqual(fetched)
    }
  })

  test(`web_fetch (${system}): public redirects resolve and pin each hop, accept five hops and use the final headers and body`, async ($, on) => {
    const urls = ['https://example.com/start', 'https://example.com/next', 'http://other.example:8080/page',
      'https://ipv6.example/end', 'https://ipv6.example/again', 'https://example.com/final']
    const locations = ['/next', 'http://other.example:8080/page', 'https://ipv6.example/end', 'again', 'https://example.com/final']
    const publicAddresses = ['2606:4700:4700::1111', '::5db8:d822', '64:ff9b::5db8:d822', '2002:5db8:d822::1',
      '::ffff:0:5db8:d822', '::5efe:5db8:d822', PUBLIC_IP, '8.0.0.8']
    let page = 0
    const w = world(on, baseConfig, LOCAL, { stdout: '', code: 0 }, argv => {
      if (argv[0] === resolver) return { exitCode: 0, stdout: (argv[hostIndex] === 'ipv6.example' ? publicAddresses : [PUBLIC_IP]).map(dnsAnswer).join('') }
      const location = locations[page++]
      return { exitCode: 0, stdout: 'HTTP/1.1 100 Continue\r\nLocation: http://127.0.0.1/ignored\r\n\r\n' +
        (location ? `HTTP/2 302\r\nlOcAtIoN: ${location}\r\n\r\nredirect body` :
          'HTTP/2 200\r\nContent-Type: text/html\r\nX-Test: header only\r\n\r\n<p>Public page</p>') }
    })
    w.system = system
    let verdict: { decision: 'allow' | 'ask' | 'deny'; reason?: string } = { decision: 'allow' }
    on('tool.check', { tool: 'mcp__model-mod__web_fetch' }, async () => verdict)
    const outcome = await fetchOutcome($, urls[0]!)
    expect(outcome).toContain('Public page')
    expect(outcome).not.toMatch(/header only|redirect body|Continue/)
    const curls = w.ran.filter(argv => argv[0] === 'curl')
    expect(curls.map(argv => argv[argv.length - 1])).toEqual(urls)
    expect(w.ran.filter(argv => argv[0] === resolver)).toEqual(urls.map(url => dnsCommand(new URL(url).hostname)))
    const mixedResolve = `ipv6.example:443:[2606:4700:4700::1111],[::5db8:d822],[64:ff9b::5db8:d822],[2002:5db8:d822::1],[::ffff:0:5db8:d822],[::5efe:5db8:d822],${PUBLIC_IP},8.0.0.8`
    expect(curls.map(argv => argv[argv.indexOf('--resolve') + 1])).toEqual([
      `example.com:443:${PUBLIC_IP}`, `example.com:443:${PUBLIC_IP}`, `other.example:8080:${PUBLIC_IP}`,
      mixedResolve, mixedResolve, `example.com:443:${PUBLIC_IP}`,
    ])
    for (const argv of curls) {
      expect(argv[1]).toBe('-q')
      expect(argv).toContain('-i')
      expect(argv.some(arg => /^-[^-]*L/.test(arg))).toBe(false)
      expect(argv).not.toContain('--location')
      expect(argv[argv.indexOf('--proto') + 1]).toBe('=http,https')
      expect(argv[argv.indexOf('--max-time') + 1]).toBe('60')
      expect(argv[argv.indexOf('--max-filesize') + 1]).toBe('3000000')
      expect(argv[argv.indexOf('--noproxy') + 1]).toBe('*')
      expect(argv[argv.length - 2]).toBe('--')
    }

    // "Do not ask again" remembers the host: another path on it is fetched unasked, another host and a long URL are asked about.
    verdict = { decision: 'ask' }
    const host = (name: string) => `${name}-${system.toLowerCase()}.example`
    const long = `https://${host('b')}/${'a'.repeat(400)}`
    // The parser drops tabs, so 300 of them must not push the fetched host out of the text the user approves.
    const padded = `https://${'\t'.repeat(300)}${host('c')}/path`
    w.answers = ['Yes, and do not ask again this session', 'Yes', 'Yes', 'Yes']
    expect(await fetchOutcome($, `https://${host('a')}/one`)).toContain('Public page')
    expect(await fetchOutcome($, `https://${host('a')}/two?q=1`)).toContain('Public page')
    expect(w.questions.map(q => q.question)).toEqual([`Fetch https://${host('a')}/one?`])
    verdict = { decision: 'deny', reason: 'Host permission rule denied this URL.' }
    const runsBeforeDeny = w.ran.length
    expect(await fetchOutcome($, `https://${host('a')}/denied`)).toContain(verdict.reason!)
    expect(w.questions.map(q => q.question)).toEqual([`Fetch https://${host('a')}/one?`])
    expect(w.ran.length).toBe(runsBeforeDeny)
    verdict = { decision: 'ask' }
    expect(await fetchOutcome($, `https://${host('b')}/`)).toContain('Public page')
    expect(await fetchOutcome($, long)).toContain('Public page')
    expect(w.questions.map(q => q.question).slice(1)).toEqual([
      `Fetch https://${host('b')}/?`, `Fetch ${long.slice(0, 300)}... (${long.length - 300} more characters)?`])
    const curlCount = w.ran.filter(argv => argv[0] === 'curl').length
    expect(await fetchOutcome($, padded)).toContain('Public page')
    expect(w.questions.map(q => q.question).slice(3)).toEqual([`Fetch https://${host('c')}/path?`])
    const lastCurl = w.ran.filter(argv => argv[0] === 'curl')
    expect(lastCurl.length).toBe(curlCount + 1)
    expect(lastCurl[lastCurl.length - 1]!.at(-1)).toBe(`https://${host('c')}/path`)
  })

  test(`web_fetch (${system}): a sixth redirect is refused without fetching its destination`, async ($, on) => {
    let page = 0
    const w = world(on, baseConfig, LOCAL, { stdout: '', code: 0 }, argv => ({ exitCode: 0,
      stdout: argv[0] === resolver ? dnsAnswer(PUBLIC_IP) : `HTTP/1.1 302 Found\r\nLocation: /hop-${++page}\r\n\r\n` }))
    w.system = system
    on('tool.check', async () => ({ decision: 'allow' as const }))
    expect(await fetchOutcome($, 'https://example.com/start')).toContain('Too many redirects.')
    const curls = w.ran.filter(argv => argv[0] === 'curl')
    expect(curls.length).toBe(6)
    expect(curls[curls.length - 1]![curls[curls.length - 1]!.length - 1]).toBe('https://example.com/hop-5')
  })

  test(`web_fetch (${system}): resolver failures never reach curl`, async ($, on) => {
    let reply: RunReply | undefined
    const w = world(on, baseConfig, LOCAL, { stdout: '', code: 0 }, () => {
      if (!reply) throw new Error('resolver missing')
      return reply
    })
    w.system = system
    on('tool.check', async () => ({ decision: 'allow' as const }))
    for (reply of [undefined, { exitCode: 1, stdout: dnsAnswer(PUBLIC_IP) },
      { exitCode: 0, stdout: '' }, { exitCode: 0, stdout: 'garbled' },
      { exitCode: 0, stdout: dnsAnswer(PUBLIC_IP) + (mac ? 'ipv6_address: not-an-ip\n' : 'not-an-ip STREAM\n') },
      { exitCode: 0, stdout: dnsAnswer('012.0.0.1') }, { exitCode: 0, stdout: dnsAnswer('01.2.3.4') },
      { exitCode: 0, stdout: dnsAnswer(PUBLIC_IP), isStdoutTruncated: true }]) {
      expect(await fetchOutcome($, 'https://example.com/page')).toContain('The host could not be resolved.')
      expect(w.ran[w.ran.length - 1]).toEqual(dnsCommand('example.com'))
    }
    expect(w.ran.some(argv => argv[0] === 'curl')).toBe(false)
  })
}

test('options: the store keeps a model the bridge took over even when 300 are already known', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: SSE_OK, code: 0 }, { exitCode: 22, stdout: '' })
  w.store.models = Array.from({ length: 300 }, (_, i) => `gpt-old-${i}`)
  w.models = ['gpt-new']
  await $.command.run({ command: 'model-mod:setup', args: '', origin: { kind: 'composer' }, presentation: { layout: 'main', columns: 80 } } as never)
  expect(w.store.models).toContain('gpt-new')
  expect(w.store.models).toContain('gpt-old-0')
})

test('fallback: a manual choice after a switch is respected until that window resets', { options: FALLBACK_OPTIONS }, async ($, on) => {
  const w = fbWorld(on)
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual(['gpt-fb'])
  w.current = 'claude-opus-5-5'          // the person goes back to the subscription by hand
  await $.turn.complete(END)
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual(['gpt-fb'])
  await w.clock.set(HOUR + 1)             // reset: the window is no longer used up, the switch is possible again later
  w.limits = [{ kind: 'five_hour', percentUsed: 100, resetsAt: new Date(3 * HOUR).toISOString() }]
  await $.turn.complete(END)
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual(['gpt-fb', 'gpt-fb'])
})

test('fallback: a model of another plugin is not switched away from', { options: FALLBACK_OPTIONS }, async ($, on) => {
  const w = fbWorld(on, 'gpt-other-plugin')
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual([])
})


const SETUP = { command: 'model-mod:setup', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as const

for (const scope of ['local', 'project', 'user'] as const) {
  test(`setup: Keep → All saves options at ${scope} install without any file write`, { options: OPTIONS }, async ($, on) => {
    const w = world(on, null, LOCAL, { stdout: '', code: 0 })
    w.scopes[scope] = { enabledPlugins: { 'model-mod@test-market': true, 'other@test-market': true } }
    w.models = [LOCAL, 'gpt-other', 'claude-sonnet-5-5', 'gpt-image-2']
    const out = await $.command.run(SETUP)
    expect(out.text).toContain('2 local models selected')
    expect(w.writes).toEqual([])
    expect(w.ran).toEqual([])
    expect(w.saved).toEqual([{ key: 'model-mod.baseUrl', value: OPTIONS.baseUrl }, { key: 'model-mod.models', value: '' }])
    expect(w.questions.length).toBe(2)
    expect(w.questions[1]!.labels[0]).toBe('All (recommended)')
  })
}

for (const baseUrl of ['http://localhost:9999/proxy', 'https://my-anthropic.com/proxy']) {
  test(`setup: Change URL fetches and saves ${baseUrl}`, { options: OPTIONS }, async ($, on) => {
    const w = world(on, null, LOCAL, { stdout: '', code: 0 })
    w.models = [LOCAL]; w.scopes.project = { enabledPlugins: { 'model-mod@test': true } }
    w.answers = ['Change', baseUrl + '/', 'Use stored key', 'All (recommended)']
    const out = await $.command.run(SETUP)
    expect(out.text).toContain('1 local models selected')
    expect(w.fetched[0]!.url).toBe(baseUrl + '/v1/models')
    expect(w.saved[0]!.value).toBe(baseUrl)
  })
}

test('setup: API option failure restores the endpoint and model cache', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  w.configValues = { baseUrl: OPTIONS.baseUrl, models: LOCAL }
  w.store.models = [LOCAL]
  w.models = ['gpt-other']
  w.configSet = key => key.endsWith('.models') ? { deny: 'locked' } : undefined
  w.answers = ['Change', 'http://localhost:9999/proxy', 'Use stored key', 'All (recommended)']
  expect((await $.command.run(SETUP)).text).toContain('previous settings restored')
  expect(w.saved).toContainEqual({ key: 'model-mod.baseUrl', value: OPTIONS.baseUrl })
  expect(w.store.models).toEqual([LOCAL])
})

test('setup: subset uses pages of at most four IDs, ignores unknown Other text, and allows empty pages', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  w.models = Array.from({ length: 9 }, (_, i) => `gpt-${i}`)
  w.scopes.user = { enabledPlugins: { 'model-mod@test': true } }
  w.answers = ['Keep (recommended)', 'Choose a subset', 'gpt-0,gpt-3,not-listed', '', 'gpt-8']
  const out = await $.command.run(SETUP)
  expect(out.text).toContain('Ignored text')
  expect(w.questions.slice(2).map(q => q.header)).toEqual(['Models 1/3', 'Models 2/3', 'Models 3/3'])
  expect(w.questions.slice(2).every(q => q.multiSelect && q.labels.length <= 4 && q.labels.length >= 2)).toBe(true)
  expect(w.writes).toEqual([])
  expect(w.saved[1]!.value).toBe('gpt-0,gpt-3,gpt-8')
})

test('setup: an empty subset offers another pass, and Other accepts only exact listed IDs', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  w.models = [LOCAL, 'gpt-other']; w.scopes.user = { enabledPlugins: { 'model-mod@test': true } }
  w.answers = ['Keep (recommended)', 'Choose a subset', '', 'Choose again (recommended)', LOCAL]
  await $.command.run(SETUP)
  expect(w.questions[3]!.question).toContain('At least one')
  expect(w.saved[1]!.value).toBe(LOCAL)
})

for (const status of [404, 200]) {
  test(`setup: unsupported model list (${status}) permits manual IDs`, { options: OPTIONS }, async ($, on) => {
    const w = world(on, null, LOCAL, { stdout: '', code: 0 })
    w.httpStatus = status; w.httpBody = '<html>no model endpoint</html>'
    w.scopes.user = { enabledPlugins: { 'model-mod@test': true } }
    w.answers = ['Keep (recommended)', 'gpt-manual, claude-sonnet-5-5, gpt-image-2']
    const out = await $.command.run(SETUP)
    expect(out.text).toContain('1 local models selected')
    expect(w.questions[1]!.question).toContain('The model list was not found')
    expect(w.questions[1]!.question).toContain('baseUrl does not end in /v1')
    expect(w.saved[1]!.value).toBe('gpt-manual')
    if (status === 404) {
      w.httpStatus = undefined; w.httpStatuses = [404, 404, 404]; w.models = [LOCAL]
      w.answers = ['Keep (recommended)', 'Try again', 'Try again', 'Try again', 'All (recommended)']
      expect((await $.command.run(SETUP)).text).toContain('1 local models selected')
      expect(w.fetched.length).toBe(5)
      expect(w.saved.at(-1)).toEqual({ key: 'model-mod.models', value: '' })
      const saved = [...w.saved], cached = [...w.store.models as string[]]
      w.httpStatus = 404
      w.answers = ['Keep (recommended)', 'Try again', 'Try again', 'Try again', 'Try again']
      expect((await $.command.run(SETUP)).text).toContain('retry limit reached; nothing changed')
      expect(w.fetched.length).toBe(9)
      expect(w.saved).toEqual(saved)
      expect(w.store.models).toEqual(cached)
    }
  })
}
for (const status of [undefined, 401, 500, 503]) {
  test(`setup: upstream failure (${status ?? 'network'}) never offers a manual fallback`, { options: OPTIONS }, async ($, on) => {
    const w = world(on, null, LOCAL, { stdout: '', code: 0 })
    w.httpStatus = status
    const out = await $.command.run(SETUP)
    expect(out.text).toContain('model list failed')
    expect(w.questions.length).toBe(1)
    expect(w.writes).toEqual([]); expect(w.saved).toEqual([])
  })
}

test('setup: dismissing any question changes nothing', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  w.models = [LOCAL]; w.answers = ['Keep (recommended)', null]
  const out = await $.command.run(SETUP)
  expect(out.text).toContain('setup cancelled, nothing changed')
  expect(w.writes).toEqual([]); expect(w.saved).toEqual([]); expect(w.store).toEqual({})
})

// The setup menus as a pane. A test works the pane as a person does: it draws the Pane the plugin renders and presses a row.
// The press answers the flow from a task of its own, which flush() lets run.
const SETUP_PANE = { plugin: 'model-mod', component: 'Pane', requestId: 'model-mod-setup', surface: 'terminal' } as const
const paneProps = (bodyRows = 14) => ({ title: 'model-mod setup', isFocused: true, bodyColumns: 76, placement: 'inline', scroll: { offset: 0, bodyRows }, view: {} }) as const
async function flush(w: World): Promise<void> { for (let i = 0; i < 20; i++) await w.clock.advance(1) }
async function choose($: Engine, w: World, key: string): Promise<void> {
  const ui = await $.ui.mount({ ...SETUP_PANE, props: paneProps() })
  await ui.press({ key: 'c:' + key })
  await ui.unmount()
  await flush(w)
}
function transcript(on: On): string[] {
  const lines: string[] = []
  on('ui.log', async (_$, e) => { lines.push(e.text); return { value: undefined } })
  return lines
}

test('setup: a fixed menu asked as a dialog takes only a listed option; text typed under Other is asked again, never a cancel', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  w.models = [LOCAL]; w.scopes.user = { enabledPlugins: { 'model-mod@test': true } }
  w.answers = ['something typed', 'Keep (recommended)', 'All (recommended)']
  const out = await $.command.run(SETUP)
  expect(out.text).toContain('1 local models selected')
  expect(w.questions[1]!.question.startsWith('請選擇列出的選項')).toBe(true)
  expect(w.questions[1]!.labels).toEqual(w.questions[0]!.labels)
  expect(w.opened).toEqual(['model-mod-setup'])
  // Three answers that are not listed end the setup in words, with nothing changed.
  w.saved = []; w.answers = ['a', 'b', 'c']
  expect((await $.command.run(SETUP)).text).toContain('setup cancelled, nothing changed')
  expect(w.saved).toEqual([])
})

test('setup: the fixed menus open in a pane; the command answers at once and the result goes to the transcript', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  const logged = transcript(on)
  w.paneSeat = true; reloads(w, $, 'alive'); w.configValues = { models: LOCAL } // both writes change an option
  w.models = [LOCAL, 'gpt-other']; w.scopes.user = { enabledPlugins: { 'model-mod@test': true } }
  expect(await $.command.run(SETUP)).toEqual({})
  expect(w.questions).toEqual([])
  // One setup at a time: a second one while the menu is open is refused and opens nothing.
  expect((await $.command.run(SETUP)).text).toContain('already open')
  expect(w.opened).toEqual(['model-mod-setup'])
  const ui = await $.ui.mount({ ...SETUP_PANE, props: paneProps() })
  expect(await ui.find({ type: 'Text', text: /Choose an upstream/ })).toBeTruthy()
  // The rows are the fixed answers only: no text box.
  expect(await ui.findAll({ type: 'Button' })).toHaveLength(3)
  expect(await ui.find({ type: 'Input' })).toBeFalsy()
  await ui.unmount()
  await choose($, w, 'Compatible API server')
  await choose($, w, 'Keep (recommended)')
  await choose($, w, 'All (recommended)')
  expect(logged.join('\n')).toContain('2 local models selected')
  expect(w.saved).toEqual([{ key: 'model-mod.baseUrl', value: OPTIONS.baseUrl }, { key: 'model-mod.models', value: '' }])
  expect(w.questions).toEqual([])
  // One pane served all three menus and was closed when the setup ended.
  expect(w.opened).toEqual(['model-mod-setup']); expect(w.closed).toEqual(['model-mod-setup'])
  // The flow is over: the next setup opens a menu again instead of being refused.
  expect(await $.command.run(SETUP)).toEqual({})
  expect(w.opened).toHaveLength(2)
})

test('setup: a pane that is too small hands the menu to a dialog, and the setup finishes there', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  const logged = transcript(on)
  w.paneSeat = true; reloads(w, $, 'alive'); w.models = [LOCAL]; w.scopes.user = { enabledPlugins: { 'model-mod@test': true } }
  w.answers = ['Keep (recommended)', 'All (recommended)']
  // Nothing beneath the plugin draws: this hook stands for the engine's own drawing of a pane the plugin leaves.
  on('ui.render', ($, e) => h($.ui.resolve(e).Text, {}, 'engine') as never)
  expect(await $.command.run(SETUP)).toEqual({})
  const small = await $.ui.mount({ ...SETUP_PANE, props: paneProps(2) })
  await flush(w)
  await small.unmount()
  expect(w.questions[0]!.question).toContain('Keep the API endpoint')
  expect(logged.join('\n')).toContain('1 local models selected')
  // After the fallback the rest of the setup does not try another pane.
  expect(w.opened).toEqual(['model-mod-setup'])
})

// A menu waits for the pane's answer when something else needs the keyboard (here /model-mod:model finds no seat for its
// picker and asks as a dialog). The waiting menu ends as closed, like Esc: the setup is cancelled and can be started again.
test('setup: a dialog from another path closes the pane and cancels the menu it was waiting on', { options: { ...OPTIONS, models: LOCAL } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  const logged = transcript(on)
  w.paneSeat = true; w.models = [LOCAL]; w.scopes.user = { enabledPlugins: { 'model-mod@test': true } }
  expect(await $.command.run(SETUP)).toEqual({})
  expect((await $.command.run(SETUP)).text).toContain('already open')
  w.paneSeat = false; w.answers = [null]
  await $.command.run({ command: 'model-mod:model', args: '', origin: { kind: 'composer' } } as never)
  await flush(w)
  expect(w.questions.map(q => q.question)).toEqual([expect.stringContaining('Choose a model')])
  expect(w.closed).toContain('model-mod-setup')
  expect(logged.join('\n')).toContain('setup cancelled, nothing changed')
  expect(w.saved).toEqual([])
  // The setup is over, so the next one is not refused.
  w.paneSeat = true
  expect(await $.command.run(SETUP)).toEqual({})
  expect(w.opened.filter(id => id === 'model-mod-setup')).toHaveLength(2)
})

// Esc while the pane shows "Working…": no menu waits for it, but the setup ends at its next question or write. A step
// already running (the model list request) finishes, and its result is neither written nor followed by a question.
test('setup: closing the pane during "Working…" asks nothing more and writes nothing', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  const logged = transcript(on)
  w.paneSeat = true; w.models = [LOCAL, 'gpt-other']; w.scopes.user = { enabledPlugins: { 'model-mod@test': true } }
  // The model list request is in flight when the pane closes.
  w.fetchDelay = 5000
  expect(await $.command.run(SETUP)).toEqual({})
  await choose($, w, 'Compatible API server')
  await choose($, w, 'Keep (recommended)')
  expect(w.fetched).toHaveLength(1)
  w.openPanes.delete('model-mod-setup') // Esc: the engine closes the pane
  await w.clock.advance(5000); await flush(w)
  expect(logged.join('\n')).toContain('setup cancelled, nothing changed')
  expect(logged.join('\n')).not.toContain('chat models') // the list that arrived late is not printed either
  expect(w.questions).toEqual([]); expect(w.saved).toEqual([]); expect(w.store).toEqual({}); expect(w.opened).toEqual(['model-mod-setup'])
  // The last menu is answered and the settings are being read when the pane closes: nothing is written.
  w.fetchDelay = 0; w.listDelay = 5000; logged.length = 0
  expect(await $.command.run(SETUP)).toEqual({})
  await choose($, w, 'Compatible API server')
  await choose($, w, 'Keep (recommended)')
  await choose($, w, 'All (recommended)')
  w.openPanes.delete('model-mod-setup') // Esc: the engine closes the pane
  await w.clock.advance(5000); await flush(w)
  expect(logged.join('\n')).toContain('setup cancelled, nothing changed')
  expect(w.questions).toEqual([]); expect(w.saved).toEqual([]); expect(w.store).toEqual({})
  // A setup started afterwards runs in full: the closed pane is forgotten.
  w.listDelay = 0; reloads(w, $, 'alive'); w.configValues = { models: LOCAL }; logged.length = 0
  expect(await $.command.run(SETUP)).toEqual({})
  await choose($, w, 'Compatible API server')
  await choose($, w, 'Keep (recommended)')
  await choose($, w, 'All (recommended)')
  expect(logged.join('\n')).toContain('2 local models selected')
  expect(w.saved).toEqual([{ key: 'model-mod.baseUrl', value: OPTIONS.baseUrl }, { key: 'model-mod.models', value: '' }])
})

// A write that changes an option reloads the plugin, and the module that made it can call nothing after that. A setup whose
// pane is open runs on after its command hook answered, so the plugin loaded by the reload (its session.start) must finish
// the writes, restore them after a refusal, report once and close the pane. Here the reload is the flag w.unloaded: it is set
// by the first changing write, every `$` call of the setup flow fails from then on, and the next session.start is the reload.
test('setup: the plugin loaded by the first write finishes the setup, reports once and closes the pane', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  const lines: string[] = []
  on('ui.log', async (_$, e) => { if (!w.unloaded) lines.push(e.text); return { value: undefined } }) // an unloaded module's log is dropped
  w.paneSeat = true; w.models = [LOCAL, 'gpt-other']; w.scopes.user = { enabledPlugins: { 'model-mod@test': true } }
  const results = () => lines.filter(line => !line.startsWith('Local API')) // the notice of the model list comes before the writes
  const field = (key: string) => key.slice('model-mod.'.length)
  const arrange = (refuse?: string) => {
    let reloaded = false
    w.configValues = { baseUrl: 'http://old.test', models: LOCAL }; w.saved = []; w.unloaded = false; lines.length = 0; w.closed.length = 0
    w.configSet = (key, value) => {
      if (key.endsWith('.' + refuse)) return { deny: 'locked' }
      if (w.configValues[field(key)] !== value && !reloaded) { reloaded = true; w.unloaded = true }
      w.configValues[field(key)] = value
      return undefined
    }
  }
  const setup = async () => {
    expect(await $.command.run(SETUP)).toEqual({})
    await choose($, w, 'Compatible API server'); await choose($, w, 'Keep (recommended)'); await choose($, w, 'All (recommended)')
  }
  // The endpoint is written, the plugin is replaced, and the model list is written by the plugin that replaced it.
  arrange(); await setup()
  expect(w.unloaded).toBe(true)
  expect(w.saved).toEqual([{ key: 'model-mod.baseUrl', value: OPTIONS.baseUrl }])
  expect(results()).toEqual([]); expect(w.openPanes.has('model-mod-setup')).toBe(true) // nothing is reported or closed by the unloaded module
  // The engine of this test world does not say why a call failed, so the module that began the setup cannot tell an unload from
  // another failure: it polls for the plan to be taken up (6 s of mock clock at most) and then finds the plan gone.
  w.unloaded = false; await $.session.start({ cwd: '/work' } as never); await flush(w); await w.clock.advance(6500)
  expect(w.saved).toEqual([{ key: 'model-mod.baseUrl', value: OPTIONS.baseUrl }, { key: 'model-mod.models', value: '' }])
  expect(results()).toHaveLength(1); expect(results()[0]).toContain('2 local models selected')
  expect(w.closed).toEqual(['model-mod-setup']); expect(w.openPanes.size).toBe(0)
  // The plan is finished: a later session.start neither reports nor closes again.
  await $.session.start({ cwd: '/work' } as never); await flush(w)
  expect(results()).toHaveLength(1); expect(w.closed).toEqual(['model-mod-setup'])
  // The write the new plugin makes is refused: the first write is restored there, and the person is told. This setup also
  // shows that the first one can be opened again (setup() answers `{}` only when no setup is open).
  arrange('models'); await setup()
  expect(w.unloaded).toBe(true)
  w.unloaded = false; await $.session.start({ cwd: '/work' } as never); await flush(w); await w.clock.advance(6500)
  expect(w.configValues).toMatchObject({ baseUrl: 'http://old.test', models: LOCAL })
  expect(results()).toEqual([expect.stringContaining('setup failed; previous settings restored')])
  expect(w.closed).toEqual(['model-mod-setup'])
})

// A write that changes nothing the plugin reloads for brings no new module. The module that began the setup waits for one,
// then takes the plan back and finishes it, once. A session.start that comes meanwhile (any other new session) takes the plan
// instead, and the module that began it lets go.
for (const takenOver of [true, false]) {
  test(`setup (pane): a write that reloads nothing is finished by ${takenOver ? 'a session.start that took the plan up' : 'the module that began it taking the plan back'}`, { options: OPTIONS }, async ($, on) => {
    const w = world(on, null, LOCAL, { stdout: '', code: 0 })
    const logged = transcript(on)
    w.paneSeat = true; reloads(w, $, 'none'); w.models = [LOCAL, 'gpt-other']; w.scopes.user = { enabledPlugins: { 'model-mod@test': true } }
    w.configValues = { models: LOCAL }
    expect(await $.command.run(SETUP)).toEqual({})
    await choose($, w, 'Compatible API server'); await choose($, w, 'Keep (recommended)'); await choose($, w, 'All (recommended)')
    expect(w.saved).toEqual([{ key: 'model-mod.baseUrl', value: OPTIONS.baseUrl }]) // the first changing write; the plan waits for a reload
    expect(logged.filter(line => !line.startsWith('Local API'))).toEqual([])
    if (takenOver) await $.session.start({ cwd: '/work' } as never)
    for (let i = 0; i < 70; i++) await w.clock.advance(250) // each write that waits in vain for a reload takes up to 6 s
    await flush(w)
    expect(logged.filter(line => !line.startsWith('Local API'))).toEqual([expect.stringContaining('2 local models selected')])
    expect(w.saved).toEqual([{ key: 'model-mod.baseUrl', value: OPTIONS.baseUrl }, { key: 'model-mod.models', value: '' }])
    expect(w.closed).toEqual(['model-mod-setup']); expect(w.openPanes.size).toBe(0)
    expect(await $.command.run(SETUP)).toEqual({})
  })
}

// The first changing write is refused: nothing was reloaded, the module that began the setup takes the plan back, restores
// and reports once. Another write of the same plan that fails while it still holds the plan does the same.
test('setup (pane): a refused first write is reported once by the module that began the setup', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  const logged = transcript(on)
  w.paneSeat = true; reloads(w, $, 'alive'); w.models = [LOCAL, 'gpt-other']; w.scopes.user = { enabledPlugins: { 'model-mod@test': true } }
  w.configSet = key => key.endsWith('.baseUrl') ? { deny: 'locked' } : undefined
  expect(await $.command.run(SETUP)).toEqual({})
  await choose($, w, 'Compatible API server'); await choose($, w, 'Keep (recommended)'); await choose($, w, 'All (recommended)')
  await flush(w)
  expect(logged.filter(line => !line.startsWith('Local API'))).toEqual([expect.stringContaining('setup failed; previous settings restored')])
  expect(w.saved).toEqual([]); expect(w.closed).toEqual(['model-mod-setup']); expect(w.openPanes.size).toBe(0)
  expect(await $.command.run(SETUP)).toEqual({})
})

// A `$` call that fails while the module is still loaded is a failure of the setup, not a hand-over to a plugin that does
// not exist: the person is told and the pane is closed. (The call that fails is the settings read before the first step.)
test('setup (pane): a failure that is not an unload ends the setup with a text instead of leaving the pane open', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  const logged = transcript(on)
  w.paneSeat = true; reloads(w, $, 'alive'); w.models = [LOCAL, 'gpt-other']; w.scopes.user = { enabledPlugins: { 'model-mod@test': true } }
  w.configValues = { models: LOCAL }
  let lists = 0, atFirstSet = -1, failAt = Infinity
  w.onList = () => { if (++lists === failAt) throw new Error('boom') }
  w.onSet = () => { if (atFirstSet < 0) atFirstSet = lists }
  const run = async () => {
    expect(await $.command.run(SETUP)).toEqual({})
    await choose($, w, 'Compatible API server'); await choose($, w, 'Keep (recommended)'); await choose($, w, 'All (recommended)')
    await flush(w)
  }
  await run() // learns how many settings reads come before the first write
  expect(logged.filter(line => !line.startsWith('Local API'))).toEqual([expect.stringContaining('2 local models selected')])
  lists = 0; failAt = atFirstSet; logged.length = 0; w.saved = []; w.closed.length = 0; w.configValues = { models: LOCAL }
  await run()
  expect(w.saved).toEqual([])
  expect(logged.filter(line => !line.startsWith('Local API'))).toEqual([expect.stringContaining('setup could not complete')])
  expect(w.closed).toEqual(['model-mod-setup']); expect(w.openPanes.size).toBe(0)
  failAt = Infinity
  expect(await $.command.run(SETUP)).toEqual({})
})

test('setup: the bridge never gets a pane', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  w.paneSeat = true; w.models = [LOCAL]; w.scopes.user = { enabledPlugins: { 'model-mod@test': true } }
  expect((await $.command.run({ ...SETUP, origin: { kind: 'bridge' } } as never)).text).toContain('1 local models selected')
  expect(w.opened).toEqual([])
  expect(w.questions).toHaveLength(2)
})

for (const url of ['https://api.anthropic.com', 'https://api.anthropic.com.', 'https://claude.ai', 'https://tenant.claude.ai']) {
  test(`setup: rejects subscription endpoint ${url}`, { options: OPTIONS }, async ($, on) => {
    const w = world(on, null, LOCAL, { stdout: '', code: 0 })
    w.answers = ['Change', url]
    const out = await $.command.run(SETUP)
    expect(out.text).toContain('refused upstream URL')
    expect(w.fetched).toEqual([]); expect(w.writes).toEqual([]); expect(w.saved).toEqual([])
  })
}

test('setup: missing apiKey stops without asking for a key even while inactive', async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  await $.session.start({ cwd: '/work' } as never)
  const status = await $.command.run({ ...SETUP, command: 'model-mod:status' })
  expect(status.text).toContain('/model-mod:setup for Codex login')
  const out = await $.command.run(SETUP)
  expect(out.text).toContain('apiKey is not configured')
  expect(out.text).toContain('/plugin → model-mod configure')
  expect(w.questions).toEqual([]); expect(w.writes).toEqual([])
  expect(w.registered).toEqual([])
})

test('setup: headless run shows status without a question or changes; old command is not hooked', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  const out = await $.command.run({ ...SETUP, origin: { kind: 'sdk' } } as never)
  expect(out.text).toContain('setup is interactive')
  expect(out.text).toContain('picker=active')
  expect(w.questions).toEqual([]); expect(w.writes).toEqual([]); expect(w.saved).toEqual([])
  expect((await $.command.run({ ...SETUP, command: 'old-command', args: '' })).text).toBe('engine')
})

const MODEL = { ...SETUP, command: 'model', args: '' }
// The paged menu is what a bridge origin gets; a composer gets the pane, which these tests do not cover.
// The chosen model is applied by the client's own /model after the hook answered: step the clock past that timer.
async function picked($: { command: { run: (c: never) => Promise<{ text?: string }> } }, w: { clock: { set: (ms: number) => Promise<unknown> } }, input: unknown) {
  const out = await $.command.run(input as never)
  await w.clock.set(Date.now() + 1)
  return out
}
const PICK = { ...SETUP, command: 'model-mod:model', args: '', origin: { kind: 'bridge' } } as const

test('/model: a cached local ID excluded by the allowlist is refused without forwarding or env', { options: { ...OPTIONS, models: 'gpt-kept' } }, async ($, on) => {
  const w = world(on, null, 'claude-sonnet-5-5', { stdout: '', code: 0 })
  w.store.models = ['gpt-old']
  const out = await $.command.run({ ...MODEL, args: 'gpt-old' })
  expect(out.text).toBe('gpt-old is not in the allowlist; run /model-mod:setup.')
  expect(w.modelRuns).toEqual([])
  expect(w.envSet).toEqual([])
})

const ALIASES = ['sonnet', 'opus', 'haiku', 'fable', 'best', 'default', 'opusplan'].flatMap(id => [id, id + '[1m]'])

test('setup: official alias collisions are skipped and absent from local pages', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, 'claude-sonnet-5-5', { stdout: '', code: 0 })
  w.models = [...ALIASES, 'Cancel']
  await $.session.start({ cwd: '/work' } as never)
  expect(w.store.models).toEqual(['Cancel'])
  for (const id of ALIASES) await $.command.run({ ...MODEL, args: id })
  expect(w.modelRuns).toEqual(ALIASES)
  expect(w.envSet).toEqual([])
  const out = await $.command.run(SETUP)
  expect(out.text).toContain('1 local models selected')
  expect(out.text).toContain('skipped (collides with an official alias): ' + ALIASES.join(', '))
  w.answers = ['Local models (1)', null]
  await $.command.run(PICK)
  expect(w.questions.at(-1)!.labels).toEqual(['Cancel', '[Cancel]'])
  expect(w.envSet).toEqual([])
})

test('/model: aliases in allowlist, cache and worker options stay official', { options: {
  ...OPTIONS, models: [...ALIASES, 'gpt-a'].join(','), fallbackModel: 'sonnet', workerModel: 'opus',
} }, async ($, on) => {
  const w = world(on, null, 'claude-sonnet-5-5', { stdout: '', code: 0 })
  w.store.models = ALIASES
  await $.session.start({ cwd: '/work' } as never)
  expect(w.agents).toEqual([])
  for (const id of ALIASES) {
    await $.command.run({ ...MODEL, args: id })
    expect((await drain($.turn.step(STEP(id)))).result.answer).toBe('engine')
  }
  expect(w.modelRuns).toEqual(ALIASES)
  expect(w.envSet).toEqual([])
  expect(w.spawned).toEqual([])
  w.answers = ['Local models (1)', null]
  await $.command.run(PICK)
  expect(w.questions.at(-1)!.labels).toEqual(['gpt-a', '[Cancel]'])
})

test('setup: All caps offers and saves at the first 2000 IDs, all retained in the cache', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, 'claude-sonnet-5-5', { stdout: '', code: 0 })
  w.models = Array.from({ length: 2100 }, (_, i) => `gpt-${i}`)
  // Overlapping old entries must not displace any selected ID when the cache is full.
  w.store.models = ['gpt-0', 'gpt-old']
  const out = await $.command.run(SETUP)
  const selected = w.models.slice(0, 2000)
  expect(w.store.models).toEqual(selected)
  expect(w.saved[1]!.value).toBe(selected.join(','))
  expect(out.text).toContain('2000 local models selected')
  expect(out.text).toContain('first 2000 local model IDs (2100 listed)')
  expect(out.text).toContain('saved as an explicit allowlist')
})

test('/model-mod:model: a local selection sets env and runs the native /model; the current model is marked', { options: { ...OPTIONS, models: LOCAL } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  w.answers = [LOCAL + ' (current)']
  await picked($, w, PICK)
  expect(w.questions).toHaveLength(1)
  expect(w.questions[0]!.labels).toContain(LOCAL + ' (current)')
  expect(w.modelRuns).toEqual([LOCAL])
  expect(w.switchEnv).toEqual([LOCAL])
  expect(w.envSet).toEqual([['ANTHROPIC_CUSTOM_MODEL_OPTION', LOCAL]])
})

test('/model-mod:model: dismissing the menu never switches', { options: { ...OPTIONS, models: LOCAL } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  w.answers = [null]
  expect((await picked($, w, PICK)).text).toBe('model not changed.')
  expect(w.modelRuns).toEqual([]); expect(w.envSet).toEqual([])
})

test('/model: direct owned ID sets env; official args pass through; env failure never forwards', { options: { ...OPTIONS, models: LOCAL } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  await $.command.run({ ...MODEL, args: LOCAL })
  expect(w.modelRuns).toEqual([LOCAL]); expect(w.switchEnv).toEqual([LOCAL])
  w.envSet.length = 0
  await $.command.run({ ...MODEL, args: 'sonnet' })
  expect(w.modelRuns).toEqual([LOCAL, 'sonnet']); expect(w.envSet).toEqual([])
  w.failEnvName = 'ANTHROPIC_CUSTOM_MODEL_OPTION'
  expect((await $.command.run({ ...MODEL, args: LOCAL })).text).toContain('model not changed')
  expect(w.modelRuns).toEqual([LOCAL, 'sonnet'])
})

test('/model: empty args and official IDs pass through the native command untouched', { options: { ...OPTIONS, models: LOCAL } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  await $.command.run(MODEL)
  expect(w.modelRuns).toEqual(['']); expect(w.questions).toEqual([]); expect(w.envSet).toEqual([])
})

test('/model-mod:model: an inactive mod says so and opens nothing', async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  expect((await $.command.run(PICK)).text).toContain('inactive')
  expect(w.modelRuns).toEqual([]); expect(w.questions).toEqual([])
})

test('/model-mod:model: sdk is refused and an empty local list points to setup', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  expect((await $.command.run({ ...PICK, origin: { kind: 'sdk' } })).text).toContain('interactive session')
  expect((await $.command.run(PICK)).text).toContain('/model-mod:setup')
  expect(w.questions).toEqual([]); expect(w.modelRuns).toEqual([])
})

const CODEX_MODEL = 'main/gpt-6.1-terra'
const CODEX_OPTIONS = { codexAccounts: 'main', codexModels: 'gpt-6.1-terra', promptsDir: PROMPTS_DIR }

test('worker: a bare Codex model resolves to the only account', { options: { ...CODEX_OPTIONS, workerModel: 'gpt-6.1-terra' } }, async ($, on) => {
  const w = fbWorld(on)
  await $.session.start({ cwd: '/work' } as never)
  expect(w.agents).toEqual([{ name: 'local-worker', model: CODEX_MODEL }])
})

test('worker: a bare Codex model matching several accounts is refused', { options: { ...CODEX_OPTIONS, codexAccounts: 'main,other', workerModel: 'gpt-6.1-terra' } }, async ($, on) => {
  const w = fbWorld(on); const notes = quotaLine(on)
  await $.session.start({ cwd: '/work' } as never)
  expect(w.agents).toEqual([])
  expect(notes.statuses.map(s => 'model-mod: ' + s)).toContain('model-mod: workerModel "gpt-6.1-terra" matches several Codex accounts (main/gpt-6.1-terra, other/gpt-6.1-terra); set the full ID.')
})

test('doctor: ambiguous bare Codex model lists candidates', { options: { ...CODEX_OPTIONS, codexAccounts: 'main,other', workerModel: 'gpt-6.1-terra' } }, async ($, on) => {
  fbWorld(on); quotaLine(on)
  const text = (await $.command.run({ command: 'model-mod:doctor', args: '', origin: { kind: 'composer' } } as never)).text
  expect(text).toContain('matches several Codex accounts')
  expect(text).toContain('main/gpt-6.1-terra,'); expect(text).toContain('other/gpt-6.1-terra')
  expect(text).toContain('Use <account>/<model>.')
})

test('doctor: inactive Codex settings name the invalid model', { options: { ...CODEX_OPTIONS, codexModels: 'claude' } }, async ($, on) => {
  fbWorld(on)
  const text = (await $.command.run({ command: 'model-mod:doctor', args: '', origin: { kind: 'composer' } } as never)).text
  expect(text).toContain('The picker is inactive.')
  expect(text).toContain('Invalid codexModels.')
})

test('status and doctor: reserved API model entry is explained without exposing the key', { options: { ...OPTIONS, models: 'claude-sonnet-5-5' } }, async ($, on) => {
  world(on, null, LOCAL, { stdout: '', code: 0 })
  for (const command of ['model-mod:status', 'model-mod:doctor']) {
    const text = (await $.command.run({ command, args: '', origin: { kind: 'composer' } } as never)).text ?? ''
    expect(text.replace(/\s+/g, ' ')).toContain('models contains a reserved name (claude/anthropic): remove it in /plugin → model-mod configure.')
    expect(text).not.toContain(KEY)
  }
})

test('status and doctor: a refused API endpoint names the field to fix', { options: { ...OPTIONS, baseUrl: '127.0.0.1:9999' } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  for (const command of ['model-mod:status', 'model-mod:doctor']) {
    const text = (await $.command.run({ command, args: '', origin: { kind: 'composer' } } as never)).text ?? ''
    expect(text.replace(/\s+/g, ' ')).toContain('baseUrl is refused. Set an allowed upstream URL starting with http:// or https://')
    expect(text).not.toContain(KEY)
  }
  expect(w.fetched).toEqual([])
})

test('doctor: missing quota usage is a problem', { options: CODEX_OPTIONS }, async ($, on) => {
  quotaLine(on)
  world(on, null, CODEX_MODEL, { stdout: '', code: 0 }, argv => argv.includes('rate-limits') ? { exitCode: 0, stdout: JSON.stringify({ primary: { resetsAt: 3600 } }) } : { exitCode: 0, stdout: JSON.stringify({ loggedIn: true }) })
  const text = (await $.command.run({ command: 'model-mod:doctor', args: '', origin: { kind: 'composer' } } as never)).text
  expect(text).toContain('A quota window reported no usage figure.')
  expect(text).toContain('[!]  Codex main')
})

test('status and doctor: rounded full quota warns while upstream allows usage', { options: CODEX_OPTIONS }, async ($, on) => {
  quotaLine(on)
  world(on, null, CODEX_MODEL, { stdout: '', code: 0 }, argv => argv.includes('rate-limits') ? { exitCode: 0, stdout: JSON.stringify({ primary: { remainingPercent: 0.4, resetsAt: 3600 }, ordinaryUsageAllowed: true }) } : { exitCode: 0, stdout: JSON.stringify({ loggedIn: true }) })
  for (const command of ['model-mod:status', 'model-mod:doctor']) {
    const text = (await $.command.run({ command, args: '', origin: { kind: 'composer' } } as never)).text
    expect(text).toContain('upstream still reports usage allowed')
  }
})

test('worker: an unknown bare Codex model explains the full ID', { options: { ...CODEX_OPTIONS, workerModel: 'gpt-unknown' } }, async ($, on) => {
  const w = fbWorld(on); const notes = quotaLine(on)
  await $.session.start({ cwd: '/work' } as never)
  expect(w.agents).toEqual([])
  expect(notes.statuses).toContain('workerModel "gpt-unknown" is not one of this mod\'s model IDs; with Codex login use <account>/<model>. That feature is off.')
})

test('fallback: a bare Codex model resolves to the only account', { options: { ...CODEX_OPTIONS, fallbackModel: 'gpt-6.1-terra' } }, async ($, on) => {
  const w = fbWorld(on)
  await $.session.start({ cwd: '/work' } as never)
  expect(w.agents).toEqual([{ name: 'local-worker', model: CODEX_MODEL }])
  await $.turn.complete(END)
  expect(w.modelRuns).toEqual([CODEX_MODEL])
})

test('Codex fallback: throttles reads, switches on quota and returns after reset', { options: { ...OPTIONS, ...CODEX_OPTIONS, fallbackModel: 'gpt-fb' } }, async ($, on) => {
  let used = 20
  const w = world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0 }, argv => {
    if (argv.includes('rate-limits')) return { exitCode: 0, stdout: JSON.stringify({ primary: { remainingPercent: 100 - used, windowDurationMins: 300, resetsAt: 3600 }, ordinaryUsageAllowed: true }) }
    return { exitCode: 0, stdout: '{}' }
  })
  const settle = async () => { await w.clock.advance(1); for (let i = 0; i < 100; i++) await Promise.resolve() }
  await w.clock.set(1_000)
  await $.turn.complete(END); await settle()
  expect(w.ran.filter(a => a.includes('rate-limits')).length).toBe(1)
  used = 100
  await $.turn.complete(END); await settle()
  expect(w.ran.filter(a => a.includes('rate-limits')).length).toBe(1)
  expect(w.modelRuns).toEqual([])
  await w.clock.set(301_001)
  await $.turn.complete(END); await settle()
  expect(w.modelRuns).toEqual(['gpt-fb'])
  await w.clock.set(3_600_001)
  await $.turn.complete(END); await settle()
  expect(w.modelRuns).toEqual(['gpt-fb', CODEX_MODEL])
})

test('Codex fallback: same-account target and failed quota read never switch', { options: { ...CODEX_OPTIONS, codexModels: 'gpt-6.1-terra,gpt-other', fallbackModel: 'main/gpt-other' } }, async ($, on) => {
  let fail = false
  const w = world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0 }, argv => argv.includes('rate-limits')
    ? { exitCode: fail ? 1 : 0, stdout: JSON.stringify({ primary: { remainingPercent: 0, resetsAt: 3600 } }) }
    : { exitCode: 0, stdout: '{}' })
  const settle = async () => { await w.clock.advance(1); for (let i = 0; i < 100; i++) await Promise.resolve() }
  await w.clock.set(1000)
  await $.turn.complete(END); await settle()
  expect(w.modelRuns).toEqual([])
  fail = true
  await w.clock.set(301001)
  await $.turn.complete(END); await settle()
  expect(w.modelRuns).toEqual([])
})

test('Codex fallback: a manual model change suppresses the automatic return', { options: { ...OPTIONS, ...CODEX_OPTIONS, fallbackModel: 'gpt-fb' } }, async ($, on) => {
  const w = world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0 }, argv => argv.includes('rate-limits')
    ? { exitCode: 0, stdout: JSON.stringify({ primary: { remainingPercent: 0, resetsAt: 3600 } }) } : { exitCode: 0, stdout: '{}' })
  const settle = async () => { await w.clock.advance(1); for (let i = 0; i < 100; i++) await Promise.resolve() }
  await w.clock.set(1000)
  await $.turn.complete(END); await settle()
  expect(w.modelRuns).toEqual(['gpt-fb'])
  w.current = 'claude-sonnet-5-5'
  await $.turn.complete(END); await settle()
  await w.clock.set(3_600_001)
  await $.turn.complete(END); await settle()
  expect(w.modelRuns).toEqual(['gpt-fb'])
})

test('Codex fallback: a 429 bypasses the five-minute throttle', { options: { ...OPTIONS, ...CODEX_OPTIONS, fallbackModel: 'gpt-fb' } }, async ($, on) => {
  let used = 0
  const w = world(on, null, CODEX_MODEL, { stdout: '{"error":{"type":"rate_limit_error"}}', stderr: 'model-mod-http:429\nmodel-mod-retry-after:20\n', code: 1 }, argv => argv.includes('rate-limits')
    ? { exitCode: 0, stdout: JSON.stringify({ primary: { remainingPercent: 100 - used, resetsAt: 3600 } }) } : { exitCode: 0, stdout: '{}' })
  await w.clock.set(1000)
  await $.turn.complete(END); await w.clock.advance(1)
  expect(w.ran.filter(a => a.includes('rate-limits')).length).toBe(1)
  used = 100
  await drain($.turn.step(STEP(CODEX_MODEL)))
  await $.turn.complete(END); await w.clock.advance(1)
  expect(w.ran.filter(a => a.includes('rate-limits')).length).toBe(2)
  expect(w.modelRuns).toEqual(['gpt-fb'])
})

for (const [tier, expected, invalid] of [[' priority ', 'priority', false], [123, 'default', true]] as const) {
  test(`Codex service tier: ${tier}`, { options: { ...CODEX_OPTIONS, codexServiceTier: tier } }, async ($, on) => {
    const notes = quotaLine(on)
    world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0 })
    const status = await $.command.run({ command: 'model-mod:status', args: '', origin: { kind: 'composer' } } as never)
    expect(statusRow(status.text, 'serviceTier')).toContain(expected)
    expect(status.text.includes('invalid setting')).toBe(invalid)
    expect(notes.statuses.some(s => s?.includes('invalid codexServiceTier'))).toBe(invalid)
  })
}

test('Codex status: windows, credits and plan show remaining quota', { options: { ...CODEX_OPTIONS, codexServiceTier: 'priority' } }, async ($, on) => {
  quotaLine(on)
  const w = world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0 }, argv => {
    if (argv.includes('account-info')) return { exitCode: 0, stdout: JSON.stringify({ loginMethod: 'chatgpt', planType: 'plus' }) }
    if (argv.includes('rate-limits')) return { exitCode: 0, stdout: JSON.stringify({ primary: { remainingPercent: 62, windowDurationMins: 300, resetsAt: 1800000000 }, secondary: { remainingPercent: 81, windowDurationMins: 10080, resetsAt: 1800003600 }, credits: { hasCredits: true, balance: '5', unlimited: false }, ordinaryUsageAllowed: true }) }
    return { exitCode: 0, stdout: '{}' }
  })
  const status = await $.command.run({ command: 'model-mod:status', args: '', origin: { kind: 'composer' } } as never)
  expect(status.text).toMatch(/5h +\S+ +38% used/); expect(status.text).toMatch(/weekly +\S+ +19% used/)
  expect(status.text).toMatch(/credits +available \(5\)/); expect(status.text).toContain('Codex main · plus plan'); expect(statusRow(status.text, 'serviceTier')).toBe('priority')
  await drain($.turn.step(STEP(CODEX_MODEL)))
  expect(w.spawned[0]!.argv).toContain('--service-tier')
  expect(w.spawned[0]!.argv).toContain('priority')
})

// Two Codex accounts: `main` is out of 5h quota and says why, `other` cannot be read. The command asks for the quota
// of both side by side, shows a toast while it waits, and one account failing does not hide the other.
const TWO_ACCOUNTS = { ...CODEX_OPTIONS, codexAccounts: 'main,other' }
const twoAccountRuns = (argv: readonly string[]) => {
  const other = argv.join(' ').includes('/accounts/other')
  if (argv.includes('rate-limits')) return other ? { exitCode: 1, stdout: '' } : { exitCode: 0, stdout: JSON.stringify({ primary: { remainingPercent: 0, windowDurationMins: 300, resetsAt: 1800000000 }, secondary: { remainingPercent: 55, windowDurationMins: 10080, resetsAt: 1800003600 }, rateLimitReachedType: 'workspace_member_usage_limit_reached', ordinaryUsageAllowed: false }) }
  if (argv.includes('account-info')) return { exitCode: 0, stdout: JSON.stringify({ loginMethod: 'chatgpt', planType: 'plus' }) }
  return { exitCode: 0, stdout: JSON.stringify({ pythonVersion: '3.12.0', codexVersion: '0.166.0', versionStatus: 'ok', loggedIn: true }) }
}

test('Codex status: an account that cannot be read does not hide the others; a limited one says why', { options: TWO_ACCOUNTS }, async ($, on) => {
  const notes = quotaLine(on)
  world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0 }, twoAccountRuns)
  const text = (await $.command.run({ command: 'model-mod:status', args: '', origin: { kind: 'composer' }, presentation: { columns: 80, isFullscreen: false } } as never)).text
  const lines = text.split('\n')
  const main = lines.findIndex(l => l.includes('Codex main · plus plan'))
  expect(lines[main]).toMatch(/^\[LIMIT\] /)
  expect(lines[main + 1]).toMatch(/^\[LIMIT\] +5h .*100% used/)
  expect(text).toContain('limit reached: workspace member usage limit reached')
  expect(text).toMatch(/weekly +\S+ +45% used/)
  const other = lines.findIndex(l => l.includes('Codex other'))
  expect(lines[other]).toMatch(/^\[!\] /)
  expect(lines[other + 1]).toContain('無法取得: rate-limit request failed (exit 1)')
  expect(Math.max(...lines.map(l => [...l].length))).toBeLessThanOrEqual(80)
  expect(notes.toasts).toEqual(['Reading Codex quota…']); expect(notes.statuses).toEqual([])
})

test('Codex status: the three helper reads of an account start together', { options: CODEX_OPTIONS }, async ($, on) => {
  quotaLine(on)
  const w = world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0 }, twoAccountRuns)
  w.runDelay = 5000
  const pending = $.command.run({ command: 'model-mod:status', args: '', origin: { kind: 'composer' } } as never)
  for (let i = 0; i < 20; i++) await w.clock.advance(1)
  expect(w.rateStarted).toBe(true)
  expect(w.ran.some(argv => argv.includes('check'))).toBe(true); expect(w.ran.some(argv => argv.includes('account-info'))).toBe(true)
  await w.clock.advance(5000)
  expect((await pending).text).toContain('Codex main')
})

test('status: an API upstream shows no quota bar; NO_COLOR gives plain ASCII bars without escape codes', { options: { ...OPTIONS, ...CODEX_OPTIONS } }, async ($, on) => {
  quotaLine(on)
  world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0 }, twoAccountRuns, { NO_COLOR: '1' })
  const text = (await $.command.run({ command: 'model-mod:status', args: '', origin: { kind: 'composer' } } as never)).text
  const lines = text.split('\n')
  const api = lines.findIndex(l => l.includes('API 127.0.0.1'))
  expect(lines[api]).toMatch(/^\[--\] /)
  expect(lines[api + 1]).toContain('沒有額度資料')
  expect(lines[api + 1]).not.toMatch(/% used|\[[#-]+\]/)
  expect(text).not.toContain('\x1b')
  expect(text).toMatch(/5h +\[#+\]/); expect(text).not.toMatch(/[█░─]/)
})

test('Codex fallback: unknown reset warns only once and does not switch', { options: { ...OPTIONS, ...CODEX_OPTIONS, fallbackModel: 'gpt-fb' } }, async ($, on) => {
  const w = world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0 }, argv => argv.includes('rate-limits')
    ? { exitCode: 0, stdout: JSON.stringify({ ordinaryUsageAllowed: false }) } : { exitCode: 0, stdout: '{}' })
  const notes: string[] = []
  on('ui.status', async (_$, e) => { if (e.text) notes.push(e.text); return { value: undefined } })
  await w.clock.set(1000)
  await $.turn.complete(END); await w.clock.advance(1)
  await w.clock.set(301001)
  await $.turn.complete(END); await w.clock.advance(1)
  expect(w.modelRuns).toEqual([])
  expect(notes.filter(text => text.includes('reset time is unknown')).length).toBe(1)
  expect(notes.every(text => !text.startsWith('model-mod: '))).toBe(true)
})

test('Codex fallback: a slow quota read does not block turn completion', { options: { ...OPTIONS, ...CODEX_OPTIONS, fallbackModel: 'gpt-fb' } }, async ($, on) => {
  const w = world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0 }, argv => argv.includes('rate-limits')
    ? { exitCode: 0, stdout: JSON.stringify({ primary: { remainingPercent: 0, resetsAt: 3600 } }) } : { exitCode: 0, stdout: '{}' })
  w.runDelay = 10_000
  await w.clock.set(1000)
  await $.turn.complete(END)
  await w.clock.advance(1)
  expect(w.rateStarted).toBe(true)
  expect(w.modelRuns).toEqual([])
  await w.clock.advance(10_000)
  for (let i = 0; i < 100; i++) await Promise.resolve()
  expect(w.modelRuns).toEqual(['gpt-fb'])
})

for (const apiKey of [KEY, 'bad key']) {
  test('Codex login: status names invalid fields without exposing values', { options: { ...CODEX_OPTIONS, apiKey, codexAccounts: 'Bad Account' } }, async ($, on) => {
    world(on, null, LOCAL, { stdout: '', code: 0 })
    const status = await $.command.run({ ...SETUP, command: 'model-mod:status' })
    expect(status.text).toContain('invalid codexAccounts')
    expect(status.text).not.toContain('Bad Account')
  })
}

test('Codex login: missing account directory leaves the API active and refuses Codex IDs', { options: { ...CODEX_OPTIONS, ...OPTIONS, models: LOCAL } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: SSE_OK, code: 0 }, undefined, { HOME: '', APPDATA: '' })
  expect((await drain($.turn.step(STEP(LOCAL)))).result.answer).toBe('local answer')
  expect((await drain($.turn.step(STEP(CODEX_MODEL)))).result.answer).toContain('not in the allowlist; set codexAccountsDir in the settings file')
  expect((await $.command.run({ ...MODEL, args: CODEX_MODEL })).text).toContain('model is not in the allowlist; set codexAccountsDir in the settings file')
  expect((await $.command.run({ ...PICK, args: CODEX_MODEL })).text).toContain('model is not in the allowlist; set codexAccountsDir in the settings file')
  w.current = CODEX_MODEL
  expect((await $.command.run({ command: 'btw', args: 'What was said?', origin: { kind: 'composer' }, presentation: { layout: 'main', columns: 80 } } as never)).text).toContain('model is not in the allowlist; set codexAccountsDir in the settings file')
  const compact = await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as never)
  expect('skip' in compact ? compact.skip : undefined).toContain('model-mod: model is not in the allowlist; set codexAccountsDir in the settings file')
  expect(w.reached).toEqual([])
})

test('Codex login: streaming and auxiliary requests use the helper without an API key', { options: CODEX_OPTIONS }, async ($, on) => {
  const note = 'model-mod-note:Codex login: ignored field max_tokens'
  const w = world(on, null, CODEX_MODEL, { stdout: SSE_OK, stderr: note + '\n', code: 0 }, { exitCode: 0, stdout: '{"content":[{"type":"text","text":"summary"}]}', stderr: note + '\n' })
  const logs: string[] = []
  on('ui.log', (_$, e) => { logs.push(e.text); return { value: undefined } })
  const { chunks, result } = await drain($.turn.step(STEP(CODEX_MODEL)))
  expect(result.answer).toBe('local answer')
  expect(chunks.map(chunk => chunk.kind)).toEqual(['text', 'stop'])
  expect(w.spawned[0]!.argv[0]).toBe('python3')
  expect(w.spawned[0]!.argv.slice(1, 3)).toEqual(['-E', '-s'])
  expect(w.spawned[0]!.argv).toContain('messages')
  expect(w.spawned[0]!.argv).toContain('main/gpt-6.1-terra=gpt-6.1-terra')
  expect(w.spawned[0]!.input).not.toContain(KEY)
  expect(w.spawned[0]!.env).toBeUndefined()
  expect(w.envSet).toContainEqual(['CLAUDE_CODE_MAX_CONTEXT_TOKENS', '128000'])
  const compact = await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as never)
  expect('messages' in compact).toBe(true)
  expect(w.ran.some(argv => argv[0] === 'python3' && argv.includes('messages'))).toBe(true)
  expect(logs.some(line => line.includes('model-mod-note:'))).toBe(false)
  expect(result.answer).not.toContain('model-mod-note:')
  expect(w.store.models).toBeUndefined()
})

for (const [contextWindow, expected] of [[undefined, 475000], [272000, 272000], ['272000', 272000], [5000000, 475000]] as const) {
  test('Codex login: catalog window and explicit override ' + JSON.stringify(contextWindow) + ' -> ' + String(expected), { options: { ...CODEX_OPTIONS, ...(contextWindow ? { contextWindow } : {}) } }, async ($, on) => {
    const w = world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0 }, argv => argv.includes('windows')
      ? { exitCode: 0, stdout: '{"windows":{"gpt-6.1-terra":475000}}' } : { exitCode: 1, stdout: '' })
    await drain($.turn.step(STEP(CODEX_MODEL)))
    await drain($.turn.step(STEP(CODEX_MODEL)))
    expect(w.envSet).toContainEqual(['CLAUDE_CODE_MAX_CONTEXT_TOKENS', String(expected)])
    expect(w.ran.filter(argv => argv.includes('windows')).length).toBe(1)
    expect(w.spawned[0]!.argv).toContain(String(expected))
  })
}

for (const [model, known] of [['gpt-5.6-sol', 372000], ['gpt-5.6-terra', 921000]] as const) {
  test(`API: known window and explicit override for ${model}`, () => {
    expect(windowOf({ defaultWindow: 272000 } as never, model)).toBe(known)
    expect(windowOf({ defaultWindow: 200000, contextWindowExplicit: true } as never, model)).toBe(200000)
  })
}

test('Codex login: per-model window takes precedence', () => {
  expect(windowOf({ codex: new Map([[CODEX_MODEL, { account: 'main', model: 'gpt-6.1-terra', directory: '/account', window: 475000 }]]), contextWindowExplicit: true, defaultWindow: 272000, contextWindows: { [CODEX_MODEL]: 350000 } } as never, CODEX_MODEL)).toBe(350000)
})

test('Codex login: message_start before a 429 respects Retry-After and retries', { options: CODEX_OPTIONS }, async ($, on) => {
  const start = 'event: message_start\ndata: {"message":{"usage":{}}}\n\n'
  const error = 'event: error\ndata: {"type":"error","error":{"type":"api_error"}}\n\n'
  const w = world(on, null, CODEX_MODEL, [
    { stdout: start + error, stderr: 'model-mod-http:429\nmodel-mod-retry-after:3\n', code: 1 },
    { stdout: SSE_OK, code: 0 },
  ])
  const { result } = await drain($.turn.step(STEP(CODEX_MODEL)))
  expect(result.answer).toBe('local answer')
  expect(w.spawned.length).toBe(2)
  expect(w.ran.filter(argv => argv[0] === 'sleep')).toEqual([['sleep', '3']])
})

test('Codex login: startup and unsupported behavior failures do not retry', { options: CODEX_OPTIONS }, async ($, on) => {
  const reply: SpawnReply = { stdout: '', code: 67 }
  const w = world(on, null, CODEX_MODEL, reply, argv => argv.includes('check') ? { exitCode: 68, stdout: '{"loggedIn":false}' } : { exitCode: 0, stdout: '' })
  for (const [code, expected] of [[67, 'codex too old'], [68, 'not logged in'], [66, 'codex unavailable'], [78, 'Python too old']] as const) {
    reply.code = code; reply.stdout = ''
    const before = w.spawned.length
    const { result } = await drain($.turn.step(STEP(CODEX_MODEL)))
    expect(result.answer).toContain(`Codex login (main): ${expected}`)
    expect(w.spawned.length - before).toBe(1)
  }
  reply.code = 1
  reply.stdout = '{"error":{"type":"invalid_request_error","code":"codex_rejected_request","message":"untrusted details"}}'
  reply.stderr = 'model-mod-http:400\n'
  const rejectedBefore = w.spawned.length
  const rejected = await drain($.turn.step(STEP(CODEX_MODEL)))
  expect(rejected.result.answer).toContain('request rejected by Codex; update model-mod or report this')
  expect(rejected.result.answer).not.toContain('untrusted details')
  expect(w.spawned.length - rejectedBefore).toBe(1)
  reply.stdout = 'event: error\ndata: {"error":{"type":"api_error","code":"unsupported_item","message":"Codex login: unsupported codex behavior: commandExecution"}}\n\n'
  reply.stderr = 'model-mod-http:502\n'
  const before = w.spawned.length
  const { result } = await drain($.turn.step(STEP(CODEX_MODEL)))
  expect(result.answer).toContain('Codex used a built-in tool that model-mod does not support (commandExecution); try again, and report it if it keeps happening')
  expect(w.spawned.length - before).toBe(1)
  reply.stdout = '{"type":"error","error":{"type":"api_error","message":"Codex login: app-server turn failed","code":"bridge_error"}}'
  reply.stderr = 'model-mod-http:500\n'
  const prior = w.spawned.length
  const unauthenticated = await drain($.turn.step(STEP(CODEX_MODEL)))
  expect(unauthenticated.result.answer).toContain('not logged in')
  expect(w.spawned.length - prior).toBe(3)
  expect(w.ran.filter(argv => argv.includes('check')).length).toBe(1)
})

test('Codex protocol and missing home failures preserve their mappings', { options: CODEX_OPTIONS }, async ($, on) => {
  const reply: SpawnReply = { stdout: '', code: 65 }
  const w = world(on, null, CODEX_MODEL, reply)
  for (const [code, expected] of [[65, 'incompatible app-server protocol'], [69, 'account directory missing']] as const) {
    reply.code = code
    const before = w.spawned.length
    const { result } = await drain($.turn.step(STEP(CODEX_MODEL)))
    expect(result.answer).toContain(expected)
    expect(w.spawned.length - before).toBe(1)
  }
})

test('Codex login: missing image tool is registered once for the next prompt', { options: CODEX_OPTIONS }, async ($, on) => {
  const w = world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0 })
  const notes = quotaLine(on)
  await drain($.turn.step(STEP(CODEX_MODEL)))
  expect(w.toolDescriptions['generate_image']).toBeTruthy()
  expect(w.toolRegistrations).toBe(1)
  await w.clock.advance(1000)
  await drain($.turn.step(STEP(CODEX_MODEL)))
  expect(w.toolRegistrations).toBe(1)
  expect(notes.statuses.filter(text => text?.includes('generate_image')).length).toBe(1)
})

test('doctor: image tool listing', { options: CODEX_OPTIONS }, async ($, on) => {
  const w = world(on, null, CODEX_MODEL, { stdout: '', code: 0 })
  const doctor = async () => (await $.command.run({ command: 'model-mod:doctor', args: '', origin: { kind: 'composer' } } as never)).text ?? ''
  expect(await doctor()).toContain('[!]  image tool: not listed')
  w.toolsList = ['mcp__model-mod__generate_image']
  expect(await doctor()).toContain('[OK]  image tool: listed')
  w.toolListFailsAfter = 0
  const text = await doctor()
  expect(text).toContain('Plugin active and configuration loaded')
  expect(text).toContain('Codex main: login and quota')
  expect(text).not.toContain('image tool:')
})

test('Codex login: cancellation closes the helper and excludes API-only web search', { options: { ...CODEX_OPTIONS, imageModel: 'gpt-image-2' } }, async ($, on) => {
  const w = world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0, hang: true })
  w.toolsList = ['ToolSearch', 'mcp__model-mod__generate_image', 'mcp__model-mod__web_search', 'mcp__model-mod__web_fetch']
  const stream = $.turn.step(STEP(CODEX_MODEL))
  const first = await stream.next()
  expect(first.done).toBe(false)
  const body = JSON.parse(w.spawned[0]!.input!) as { tools?: { name: string }[] }
  expect((body.tools ?? []).map(tool => tool.name)).toEqual(['mcp__model-mod__generate_image', 'mcp__model-mod__web_fetch'])
  await stream.return(undefined as never)
  expect(w.killed).toBe(1)
  const outcome = await $.tool.call({ tool: 'mcp__model-mod__web_search' } as never).then(value => JSON.stringify(value), error => String(error))
  expect(outcome).toContain('Codex login uses native web search')
})

for (const [setting, hasWebSearch, enabled, status] of [
  ['on', true, true, 'on'], ['on', false, false, 'blocked-by-permissions'],
  ['off', true, false, 'off'], ['invalid', true, true, 'on'],
] as const) {
  test(`Codex native search: ${setting}, permission=${hasWebSearch}`, { options: { ...CODEX_OPTIONS, codexWebSearch: setting } }, async ($, on) => {
    quotaLine(on)
    const w = world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0 })
    w.toolsList = [...(hasWebSearch ? ['WebSearch'] : []), 'mcp__model-mod__web_search']
    await drain($.turn.step(STEP(CODEX_MODEL)))
    expect(w.spawned[0]!.argv.includes('--web-search')).toBe(enabled)
    const body = JSON.parse(w.spawned[0]!.input!) as { tools?: { name: string }[] }
    expect((body.tools ?? []).some(tool => tool.name === 'mcp__model-mod__web_search')).toBe(false)
    const result = await $.command.run({ command: 'model-mod:status', args: '', origin: { kind: 'composer' } } as never)
    expect(statusRow(result.text, 'webSearch')).toMatch(new RegExp('^' + status))
    if (setting === 'invalid') expect(result.text).toContain('invalid setting; using on')
  })
}

for (const setting of ['on', 'OFF', 'invalid', false] as const) {
  test(`Codex thread reuse: ${setting}`, { options: { ...CODEX_OPTIONS, codexThreadReuse: setting } }, async ($, on) => {
    quotaLine(on)
    const w = world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0 })
    on('session.id', async () => ({ value: 'test-session' }))
    on('session.end', async (_$, e) => ({ sessionId: e.sessionId }))
    await drain($.turn.step(STEP(CODEX_MODEL)))
    expect(w.spawned[0]!.argv.includes('--reuse-session')).toBe(!['OFF', 'false', 0, false].includes(setting as never))
    const status = await $.command.run({ command: 'model-mod:status', args: '', origin: { kind: 'composer' } } as never)
    expect(statusRow(status.text, 'threadReuse')).toMatch(new RegExp('^' + (['OFF', 'false', 0, false].includes(setting as never) ? 'off' : 'on')))
    if (setting === 'invalid') expect(status.text).toContain('invalid setting; using on')
    else expect(status.text).not.toContain('invalid setting')
    await $.session.end({ sessionId: 'test-session', reason: 'other' } as never)
    expect(w.ran.some(argv => argv.includes('cleanup-threads'))).toBe(!['OFF', 'false', 0, false].includes(setting as never))
  })
}

test('API reasoning is never replayed to Codex', { options: { ...OPTIONS, ...CODEX_OPTIONS, models: LOCAL } }, async ($, on) => {
  const sse = [
    ['content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: 'gAAAAfake' } }],
    ['content_block_stop', { index: 0 }],
    ['content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'api-call', name: 'Read', input: {} } }],
    ['content_block_stop', { index: 1 }], ['message_delta', { delta: { stop_reason: 'tool_use' } }], ['message_stop', {}],
  ].map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')
  const w = world(on, null, LOCAL, [{ stdout: sse, code: 0 }, { stdout: SSE_OK, code: 0 }])
  await drain($.turn.step(STEP(LOCAL)))
  w.messages = [{ role: 'user', content: [{ type: 'text', text: 'hi' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'api-call', name: 'Read', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'api-call', content: 'ok' }] }]
  await drain($.turn.step(STEP(CODEX_MODEL)))
  const body = JSON.parse(w.spawned[1]!.input!)
  expect(body.messages[1].content[0].type).toBe('tool_use')
})

test('options: leftover toolsFile, codexKeepReasoning and codexStopGate keys are ignored silently', { options: { ...OPTIONS, ...CODEX_OPTIONS, models: LOCAL, imageModel: 'NONE', toolsFile: '/missing/tools.json', codexKeepReasoning: 'invalid', codexStopGate: 'on', codexStopGateBlocks: '2' } }, async ($, on) => {
  const notes = quotaLine(on)
  const w = world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0 }, argv => {
    if (argv.includes('account-info')) return { exitCode: 0, stdout: JSON.stringify({ planType: 'plus' }) }
    if (argv.includes('rate-limits')) return { exitCode: 0, stdout: JSON.stringify({ primary: { remainingPercent: 80, windowDurationMins: 300, resetsAt: 1800000000 }, ordinaryUsageAllowed: true }) }
    if (argv.includes('windows')) return { exitCode: 0, stdout: '{}' }
    return { exitCode: 0, stdout: JSON.stringify({ pythonVersion: '3.12.0', codexVersion: '0.166.0', versionStatus: 'ok', loggedIn: true }) }
  })
  on('classic.Stop', async () => ({}))
  w.models = [LOCAL]
  w.toolsList = ['WebSearch', 'mcp__model-mod__generate_image']
  expect((await drain($.turn.step(STEP(CODEX_MODEL)))).result.answer).toBe('local answer')
  expect(w.spawned[0]!.argv).not.toContain('--no-keep-reasoning')
  expect((await drain($.turn.step(STEP(LOCAL)))).result.answer).toBe('local answer')
  const apiBody = JSON.parse(w.spawned[1]!.input!) as { tools?: { name: string }[] }
  expect((apiBody.tools ?? []).map(tool => tool.name)).not.toContain(IMAGE_CALL)
  expect(await $.classic.Stop({ session_id: 'leftover-stop', cwd: '/work', transcript_path: '/main.jsonl', stop_hook_active: false } as never)).toEqual({})
  const status = await $.command.run({ command: 'model-mod:status', args: '', origin: { kind: 'composer' } } as never)
  expect(statusRow(status.text, 'tools')).toBe('listed')
  expect(status.text).not.toContain('MCP without schema')
  expect(status.text).not.toContain('keepReasoning')
  expect(status.text).not.toContain('Stop gate')
  expect(status.text).not.toContain('Codex gate')
  expect(status.text).not.toContain('invalid setting')
  const doctor = await $.command.run({ command: 'model-mod:doctor', args: '', origin: { kind: 'composer' } } as never)
  expect(doctor.text).toContain('no problems found')
  expect(doctor.text).not.toContain('codexKeepReasoning')
  expect(doctor.text).not.toContain('Stop gate')
  expect(notes.statuses).toEqual([])
})

test('Codex native search stays off when the tool list cannot be read', { options: CODEX_OPTIONS }, async ($, on) => {
  quotaLine(on)
  const w = world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0 })
  w.toolsList = ['WebSearch']
  // The step reads the list once for the tools it offers; the permission check is the second read.
  w.toolListFailsAfter = 1
  await drain($.turn.step(STEP(CODEX_MODEL)))
  expect(w.spawned[0]!.argv.includes('--web-search')).toBe(false)
  // Status reads the tool list only for the permission check.
  w.toolListFailsAfter = 0
  w.toolListCalls = 0
  const result = await $.command.run({ command: 'model-mod:status', args: '', origin: { kind: 'composer' } } as never)
  expect(statusRow(result.text, 'webSearch')).toBe('blocked-by-permissions')
})

test('transfer retains the main transcript and requires an interactive origin', { options: CODEX_OPTIONS }, async ($, on) => {
  const w = world(on, null, CODEX_MODEL, { stdout: JSON.stringify({ text: 'transfer complete' }), code: 0 })
  on('classic.SessionStart', async () => ({}))
  on('classic.Stop', async () => ({}))
  await $.classic.SessionStart({ session_id: 'test', cwd: '/work', transcript_path: '/main.jsonl' } as never)
  await $.classic.Stop({ session_id: 'test', cwd: '/work', transcript_path: '/agent.jsonl', agent_id: 'agent', stop_hook_active: false } as never)
  const command = { command: 'model-mod:transfer', args: '' }
  const denied = await $.command.run({ ...command, origin: { kind: 'sdk' } } as never)
  expect(denied.text).toMatch(/^Transfer requires an interactive session/)
  w.answers = ['Import session']
  await $.command.run({ ...command, origin: { kind: 'composer' } } as never)
  expect(JSON.parse(w.spawned[0]!.input!).transcript).toBe('/main.jsonl')
})

test('Codex image generation requests permission and validates PNG before writing', { options: { ...OPTIONS, ...CODEX_OPTIONS, models: LOCAL, imageModel: 'gpt-image-2' } }, async ($, on) => {
  const good = JSON.stringify({ ok: true, bytes_b64: 'iVBORw0KGgppbWFnZQ==', size: 13 })
  const bad = JSON.stringify({ ok: true, bytes_b64: 'YmFk', size: 3 })
  const w = world(on, null, LOCAL, [{ stdout: good, code: 0 }, { stdout: bad, code: 0 }, { stdout: good, code: 0 }], (_argv, input) => {
    if (_argv[0] === 'bash') return { exitCode: 0, stdout: '13' }
    const path = (JSON.parse(input ?? '{}') as { path?: string }).path
    return { exitCode: 0, stdout: JSON.stringify(['new.png', 'bad.png'].includes(path ?? '') ? { ok: true, size: 13 } : { ok: false, message: 'Could not save image.' }) }
  })
  on('tool.check', { tool: 'mcp__model-mod__generate_image' }, async () => ({ decision: 'ask' as const }))
  w.answers = ['Yes, and do not ask again this session', 'Yes', 'Yes', 'No', 'Yes', 'Yes']
  const call = (path: string) => $.tool.call({ tool: 'mcp__model-mod__generate_image', prompt: 'red dot', path } as never).then(value => JSON.stringify(value), error => String(error))
  expect(await call('api.png')).toContain('Saved image')
  w.current = CODEX_MODEL
  expect(await call('new.png')).toContain('Saved image to /work/new.png')
  expect(w.questions[1]!.question).toContain('OpenAI')
  expect(w.questions[1]!.question).toContain('/work/new.png')
  expect(w.spawned[0]!.argv).toContain('python3')
  expect(w.ran.some(argv => argv.includes('--write'))).toBe(true)
  expect(await call('bad.png')).toContain('invalid PNG')
  expect(await call('declined.png')).toContain('declined')
  const questionsBeforeInvalidPaths = w.questions.length
  for (const path of ['../escape.png', './x.png', 'a/./y.png']) {
    expect(await call(path)).toContain('relative .png path')
  }
  expect(w.questions.length).toBe(questionsBeforeInvalidPaths)
  expect(w.spawned.length).toBe(2)
  expect(await call('existing.png')).toContain('Could not save image')
  expect(await call('link/escape.png')).toContain('Could not save image')
  expect(w.spawned.length).toBe(2)
})

// Every place the Codex branch of generate_image can end, in the order it reaches them: the path check, the helper, the PNG
// check, the write. `stage` says how far a case gets (a helper is spawned from 'helper' on, a write runs at 'write').
test('generate_image (Codex login): each helper outcome keeps its exact text and stops where it should', { options: CODEX_OPTIONS }, async ($, on) => {
  const GOOD = { ok: true, bytes_b64: 'iVBORw0KGgppbWFnZQ==', size: 13 }
  const CHECK_FAILED = 'Could not check image output path.'
  const NOT_SAVED = 'Could not save image; check the path and ensure the file does not already exist.'
  const NOT_PNG = 'Codex returned an invalid PNG or an image exceeding 20 MB.'
  let check: RunReply, write: RunReply
  const helper: SpawnReply = { stdout: '', code: 0 }
  const w = world(on, null, CODEX_MODEL, helper, argv => argv.includes('--check') ? check : argv.includes('--write') ? write : { exitCode: 0, stdout: '{}' })
  let verdict: { decision: 'allow' | 'ask' } = { decision: 'allow' }
  on('tool.check', { tool: IMAGE_CALL }, async () => verdict)
  const call = (input: Record<string, unknown>) => $.tool.call({ tool: IMAGE_CALL, prompt: 'red dot', path: 'case.png', ...input } as never)
  const writes = () => w.ran.filter(argv => argv.includes('--write')).length

  type Case = { label: string; stage: 'check' | 'helper' | 'write'; check?: RunReply; helper?: unknown; closed?: true; write?: RunReply; expected: { deny: string } | { result: string } }
  const bytes = (b64?: string) => ({ ok: true, ...(b64 === undefined ? {} : { bytes_b64: b64 }), size: 1 })
  const cases: Case[] = [
    { label: 'check exits non-zero', stage: 'check', check: { exitCode: 1, stdout: '' }, expected: { deny: CHECK_FAILED } },
    { label: 'check refuses without a message', stage: 'check', check: { exitCode: 0, stdout: '{"ok":false}' }, expected: { deny: CHECK_FAILED } },
    { label: 'check prints no JSON', stage: 'check', check: { exitCode: 0, stdout: 'not json' }, expected: { deny: 'Image request failed (SyntaxError).' } },
    { label: 'helper refuses with a message', stage: 'helper', helper: { ok: false, message: 'quota used' }, expected: { deny: 'quota used' } },
    { label: 'helper refuses without a message', stage: 'helper', helper: { ok: false }, expected: { deny: 'Codex image generation failed.' } },
    { label: 'helper output over the limit', stage: 'helper', helper: 'x'.repeat(28_100_001), closed: true, expected: { deny: 'Image exceeds the 20 MB limit; request a smaller image.' } },
    { label: 'no image bytes', stage: 'helper', helper: bytes(), expected: { deny: NOT_PNG } },
    { label: 'not a PNG', stage: 'helper', helper: bytes('YmFk'), expected: { deny: NOT_PNG } },
    { label: 'a character outside base64', stage: 'helper', helper: bytes('iVBORw0KGgo!'), expected: { deny: NOT_PNG } },
    { label: 'padding before the end', stage: 'helper', helper: bytes('iVBORw0KGgo=AAAA'), expected: { deny: NOT_PNG } },
    { label: 'length not a multiple of 4', stage: 'helper', helper: bytes('iVBORw0KGgoAA'), expected: { deny: NOT_PNG } },
    { label: 'write exits non-zero', stage: 'write', write: { exitCode: 1, stdout: '' }, expected: { deny: NOT_SAVED } },
    { label: 'write refuses with a message', stage: 'write', write: { exitCode: 0, stdout: '{"ok":false,"message":"disk full"}' }, expected: { deny: 'disk full' } },
    { label: 'write refuses without a message', stage: 'write', write: { exitCode: 0, stdout: '{"ok":false}' }, expected: { deny: NOT_SAVED } },
    { label: 'saved', stage: 'write', expected: { result: 'Saved image to /work/case.png (13 bytes). Requested size and quality are not guaranteed. Open it with the Read tool to look at it.' } },
  ]
  for (const item of cases) {
    check = item.check ?? { exitCode: 0, stdout: '{"ok":true}' }
    write = item.write ?? { exitCode: 0, stdout: '{"ok":true,"size":13}' }
    helper.stdout = typeof item.helper === 'string' ? item.helper : JSON.stringify(item.helper ?? GOOD)
    const spawned = w.spawned.length, written = writes(), killed = w.killed
    const outcome = await call({ size: '1536x1024', quality: 'high' })
    expect([item.label, outcome]).toEqual([item.label, item.expected])
    expect([item.label, w.spawned.length - spawned, writes() - written]).toEqual([item.label, item.stage === 'check' ? 0 : 1, item.stage === 'write' ? 1 : 0])
    // The oversized helper is closed, and only that one.
    expect([item.label, w.killed - killed]).toEqual([item.label, item.closed ? 1 : 0])
  }
  const sent = JSON.parse(w.spawned.at(-1)!.input!) as Record<string, unknown>
  expect({ prompt: sent.prompt, size: sent.size, quality: sent.quality, account: sent.account, model: sent.model })
    .toEqual({ prompt: 'red dot', size: '1536x1024', quality: 'high', account: 'main', model: 'gpt-6.1-terra' })

  // The question names OpenAI and the full destination, and shows the prompt cut at 200 characters; a refusal starts no helper.
  verdict = { decision: 'ask' }
  w.answers = ['No']
  const started = w.spawned.length
  expect(await call({ prompt: 'a'.repeat(250), path: 'p.png' })).toEqual({ deny: 'The user declined this tool call.' })
  expect(w.questions.map(q => q.question)).toEqual([`Send this prompt to OpenAI to generate an image and save it to /work/p.png: "${'a'.repeat(200)}"?`])
  expect(w.spawned.length).toBe(started)
})

test('Codex login: at most four helpers run concurrently', { options: CODEX_OPTIONS }, async ($, on) => {
  const w = world(on, null, CODEX_MODEL, { stdout: SSE_OK, code: 0, hang: true })
  const streams = Array.from({ length: 5 }, () => $.turn.step(STEP(CODEX_MODEL)))
  await Promise.all(streams.slice(0, 4).map(stream => stream.next()))
  expect(w.spawned.length).toBe(4)
  const fifth = streams[4]!.next()
  for (let i = 0; i < 50; i++) await Promise.resolve()
  expect(w.spawned.length).toBe(4)
  await streams[0]!.return(undefined as never)
  await fifth
  expect(w.spawned.length).toBe(5)
  for (const stream of streams.slice(1)) await stream.return(undefined as never)
})

test('Codex login: a disabled API does not warn about its retained key', { options: { ...CODEX_OPTIONS, baseUrl: '', apiKey: 'bad key' } }, async ($, on) => {
  const notes = quotaLine(on)
  const w = world(on, null, CODEX_MODEL, { stdout: '', code: 0 }, () => ({ exitCode: 0, stdout: '{}' }))
  await $.session.start({ cwd: '/work' } as never)
  expect(notes.statuses.join(' ')).not.toMatch(/apiKey/i)
  const status = await $.command.run({ ...SETUP, command: 'model-mod:status' })
  expect(status.text).toContain('picker=active')
  expect(status.text).not.toContain('invalid apiKey')
  const doctor = await $.command.run({ ...SETUP, command: 'model-mod:doctor' })
  expect(doctor.text).toContain('Plugin active and configuration loaded')
  expect(doctor.text).not.toContain('API configuration')
  expect((await $.command.run(SETUP)).text).toContain('Invalid apiKey.')
  expect(w.fetched).toEqual([])
})

test('Codex login: status and setup preserve the separate upstream', { options: { ...CODEX_OPTIONS, apiKey: 'bad key' } }, async ($, on) => {
  quotaLine(on)
  const w = world(on, null, CODEX_MODEL, { stdout: '', code: 0 }, argv => {
    if (argv[1] === '--version') return { exitCode: 0, stdout: argv[0] === 'python3' ? 'Python 3.12.0' : 'codex-cli 0.166.0' }
    if (argv.includes('check')) return { exitCode: 0, stdout: JSON.stringify({ pythonVersion: '3.12.0', codexVersion: '0.166.0', versionStatus: 'untested', loggedIn: true, warnings: ['untested codex version'] }) }
    if (argv.includes('models')) return { exitCode: 0, stdout: JSON.stringify({ models: [{ id: argv.some(arg => arg.endsWith('/second')) ? 'other-chat' : 'gpt-6.1-terra' }] }) }
    return { exitCode: 0, stdout: JSON.stringify({ primary: { remainingPercent: 80, resetsAt: 1800000000 }, secondary: { remainingPercent: 70, resetsAt: 1800003600 }, ordinaryUsageAllowed: true }) }
  })
  const status = await $.command.run({ command: 'model-mod:status', args: '', origin: { kind: 'composer' } } as never)
  expect(statusRow(status.text, 'dir')).toBe('/fake-home/.config/model-mod/accounts/main')
  expect(statusRow(status.text, 'python')).toBe('3.12.0'); expect(statusRow(status.text, 'codex')).toBe('0.166.0'); expect(statusRow(status.text, 'login')).toBe('ok')
  expect(status.text).toMatch(/primary +\S+ +20% used/); expect(status.text).toMatch(/secondary +\S+ +30% used/)
  expect(status.text).not.toContain('untested')
  expect(status.text).toContain('invalid apiKey')
  w.chooseUpstream = true
  w.answers = ['Codex login (recommended)', 'main', 'All (recommended)']
  const setup = await $.command.run(SETUP)
  expect(setup.text).toContain('1 models configured; dir=/fake-home/.config/model-mod/accounts/main. Use /model-mod:model to choose one. Parent thread reuse')
  expect(w.questions[0]!.labels).toEqual(['Codex login (recommended)', 'Compatible API server', 'Manage configured upstreams'])
  expect(w.saved).toEqual([{ key: 'model-mod.codexModels', value: 'gpt-6.1-terra' }, { key: 'model-mod.codexAccounts', value: 'main' }])
  w.saved = []
  w.configSet = key => key.endsWith('.codexAccounts') ? { deny: 'locked' } : undefined
  w.answers = ['Codex login (recommended)', 'main', 'All (recommended)']
  const refused = await $.command.run(SETUP)
  expect(refused.text).toContain('previous settings restored')
  expect(w.saved).toEqual([{ key: 'model-mod.codexModels', value: 'gpt-6.1-terra' }, { key: 'model-mod.codexModels', value: '' }])
  w.saved = []
  let thrown = false
  w.configSet = key => { if (key.endsWith('.codexAccounts') && !thrown) { thrown = true; throw new Error('failed') } return undefined }
  w.answers = ['Codex login (recommended)', 'main', 'All (recommended)']
  expect((await $.command.run(SETUP)).text).toContain('previous settings restored')
  expect(w.saved).toEqual([{ key: 'model-mod.codexModels', value: 'gpt-6.1-terra' }, { key: 'model-mod.codexAccounts', value: '' }, { key: 'model-mod.codexModels', value: '' }])
  w.saved = []
  w.configSet = undefined
  w.answers = ['Codex login (recommended)', 'second', 'All (recommended)']
  const added = await $.command.run(SETUP)
  expect(w.saved).toEqual([{ key: 'model-mod.codexModels', value: 'gpt-6.1-terra,other-chat' }, { key: 'model-mod.codexAccounts', value: 'main,second' }])
  expect(added.text).toContain('Shared models: gpt-6.1-terra, other-chat.')
})

test('manage: removing a Codex account preserves the other account and refuses removed models', { options: { ...CODEX_OPTIONS, codexAccounts: 'main,other', fallbackModel: CODEX_MODEL, workerModel: CODEX_MODEL } }, async ($, on) => {
  const w = world(on, null, CODEX_MODEL, { stdout: '', code: 0 }, argv => argv.includes('check') ? { exitCode: 0, stdout: '{}' } : { exitCode: 0, stdout: '{}' })
  w.configValues = { codexAccounts: 'main,other', codexModels: 'gpt-6.1-terra', fallbackModel: CODEX_MODEL, workerModel: CODEX_MODEL }
  w.chooseUpstream = true
  w.answers = ['Manage configured upstreams', 'Codex main; dir=/fake-home/.config/model-mod/accounts/main; login=ok; models=1', 'Remove', 'Keep directory (recommended)']
  const result = await $.command.run(SETUP)
  expect(result.text).toContain('Cleared: fallbackModel, workerModel')
  expect(w.saved).toContainEqual({ key: 'model-mod.codexAccounts', value: 'other' })
  expect(w.saved).toContainEqual({ key: 'model-mod.fallbackModel', value: '' })
  expect(w.saved).toContainEqual({ key: 'model-mod.workerModel', value: '' })
  expect(w.saved.some(x => x.key.endsWith('.codexModels'))).toBe(false)
  await $.session.start({ cwd: '/work' } as never)
  expect((await drain($.turn.step(STEP(CODEX_MODEL)))).result.answer).toContain('not in the allowlist; use /model')
  expect(w.reached).not.toContain('turn.step')
  expect(w.store.retiredModels).toContain(CODEX_MODEL)
})

// A reload does not always unload the module that made the write: a hook of it still running (a background agent's turn)
// keeps it loaded, and it can call everything while the plugin the reload loaded carries the same plan on. Each step, the
// follow-up and the report of a plan are done by one of them only, and the settings end where one executor would leave them.
const MANAGE_CODEX = ['Manage configured upstreams', 'Codex main; dir=/fake-home/.config/model-mod/accounts/main; login=ok; models=1', 'Remove', 'Delete directory', 'Confirm deletion']
for (const mode of ['alive', 'dead'] as const) {
  test(`setup (pane): removing the last Codex account with its directory is done once; the module that began it is ${mode === 'alive' ? 'still loaded' : 'unloaded'}`, { options: CODEX_OPTIONS }, async ($, on) => {
    let deletions = 0
    // A second deletion of the same directory fails, as the helper's does once the directory is gone.
    const w = world(on, null, CODEX_MODEL, { stdout: '', code: 0 }, argv => argv.includes('remove-home') && deletions++ > 0 ? { exitCode: 70, stdout: '' } : { exitCode: 0, stdout: '{}' })
    const logged = transcript(on)
    w.paneSeat = true; w.configValues = { codexAccounts: 'main', codexModels: 'gpt-6.1-terra' }
    if (mode === 'alive') reloads(w, $, 'alive')
    else {
      // The first write that changes an option unloads the module that made it; the plugin loaded by the reload (session.start below) is whole.
      let unloaded = false
      w.configSet = (key, value) => {
        const field = key.slice('model-mod.'.length)
        if ((w.configValues[field] ?? '') !== value && !unloaded) { unloaded = true; w.unloaded = true }
        w.configValues[field] = value
        return undefined
      }
    }
    expect(await $.command.run(SETUP)).toEqual({})
    for (const label of MANAGE_CODEX) await choose($, w, label)
    if (mode === 'dead') {
      expect(w.unloaded).toBe(true)
      expect(logged).toEqual([]); expect(w.openPanes.has('model-mod-setup')).toBe(true) // the unloaded module reports and closes nothing
      w.unloaded = false; await $.session.start({ cwd: '/work' } as never); await flush(w)
    }
    await w.clock.advance(6500); await flush(w)
    const results = logged.filter(line => line.includes('Codex account main removed'))
    expect(results).toHaveLength(1); expect(logged.join('\n')).not.toContain('Directory deletion failed')
    expect(deletions).toBe(1)
    expect(w.saved.filter(save => save.key === 'model-mod.codexAccounts')).toEqual([{ key: 'model-mod.codexAccounts', value: '' }])
    expect(w.saved.filter(save => save.key === 'model-mod.codexModels')).toEqual([{ key: 'model-mod.codexModels', value: '' }])
    expect(w.closed).toEqual(['model-mod-setup']); expect(w.openPanes.size).toBe(0)
    // The pane is closed and the plan is gone: the next setup opens again.
    w.unloaded = false
    expect(await $.command.run(SETUP)).toEqual({})
  })
}

test('manage: an API cannot silently take over a removed Codex model', { options: { ...CODEX_OPTIONS, ...OPTIONS, models: CODEX_MODEL } }, async ($, on) => {
  const w = world(on, null, CODEX_MODEL, { stdout: '', code: 0 }, () => ({ exitCode: 0, stdout: '{}' }))
  w.models = [CODEX_MODEL]
  w.chooseUpstream = true
  w.answers = ['Manage configured upstreams', 'Codex main; dir=/fake-home/.config/model-mod/accounts/main; login=ok; models=1', 'Remove', 'Keep directory (recommended)']
  expect((await $.command.run(SETUP)).text).toContain('Codex account main removed')
  await $.session.start({ cwd: '/work' } as never)
  expect(w.store.models).not.toContain(CODEX_MODEL)
  expect((await $.command.run({ ...MODEL, args: CODEX_MODEL })).text).toContain('not in the allowlist')
  expect((await drain($.turn.step(STEP(CODEX_MODEL)))).result.answer).toContain('not in the allowlist; use /model')
  expect(w.reached).not.toContain('turn.step')
})

test('manage: refusing a setting restores earlier account settings', { options: { ...CODEX_OPTIONS, fallbackModel: CODEX_MODEL } }, async ($, on) => {
  const w = world(on, null, CODEX_MODEL, { stdout: '', code: 0 }, () => ({ exitCode: 0, stdout: '{}' }))
  w.configValues = { codexAccounts: 'main', codexModels: 'gpt-6.1-terra', fallbackModel: CODEX_MODEL }
  w.configSet = key => key.endsWith('.fallbackModel') ? { deny: 'locked' } : undefined
  w.chooseUpstream = true
  w.answers = ['Manage configured upstreams', 'Codex main; dir=/fake-home/.config/model-mod/accounts/main; login=ok; models=1', 'Remove', 'Keep directory (recommended)']
  expect((await $.command.run(SETUP)).text).toContain('previous settings restored')
  expect(w.saved).toContainEqual({ key: 'model-mod.codexAccounts', value: 'main' })
  expect(w.saved).toContainEqual({ key: 'model-mod.codexModels', value: 'gpt-6.1-terra' })
  expect(w.store.retiredModels).toEqual([])
})

test('manage: deleting the last account requires confirmation and logs out first', { options: { ...OPTIONS, ...CODEX_OPTIONS, models: LOCAL, workerModel: 'gpt-6.1-terra' } }, async ($, on) => {
  const w = world(on, null, CODEX_MODEL, { stdout: '', code: 0 }, () => ({ exitCode: 0, stdout: '{}' }))
  const notes = quotaLine(on)
  w.configValues = { codexAccounts: 'main', codexModels: 'gpt-6.1-terra', workerModel: 'gpt-6.1-terra' }
  w.chooseUpstream = true
  w.answers = ['Manage configured upstreams', 'Codex main; dir=/fake-home/.config/model-mod/accounts/main; login=ok; models=1', 'Remove', 'Delete directory', 'Confirm deletion']
  expect((await $.command.run(SETUP)).text).toContain('Codex account main removed')
  expect(w.questions.find(q => q.question.startsWith('Manage Codex account '))?.labels).toEqual(['Back', 'Log out', 'Remove'])
  expect(w.saved).toContainEqual({ key: 'model-mod.codexAccounts', value: '' })
  expect(w.saved).toContainEqual({ key: 'model-mod.codexModels', value: '' })
  expect(w.saved.some(x => x.key === 'model-mod.workerModel')).toBe(false)
  await $.session.start({ cwd: '/work' } as never)
  expect(w.agents).toEqual([])
  expect(notes.statuses).toContain('workerModel is not a model of this mod (it must be in the allowlist); that feature is off.')
  const logout = w.ran.findIndex(argv => argv.includes('logout'))
  const remove = w.ran.findIndex(argv => argv.includes('remove-home'))
  expect(logout >= 0 && remove > logout).toBe(true)
  expect((await drain($.turn.step(STEP(CODEX_MODEL)))).result.answer).toContain('not in the allowlist; use /model')
  expect(w.reached).not.toContain('turn.step')
})

test('manage: failed logout retains credentials or deletes an empty account', { options: CODEX_OPTIONS }, async ($, on) => {
  let credentialsRemain = true
  const w = world(on, null, CODEX_MODEL, { stdout: '', code: 0 }, argv => {
    if (argv.includes('logout')) return { exitCode: 1, stdout: '' }
    if (argv.includes('can-remove-home')) return { exitCode: credentialsRemain ? 70 : 0, stdout: '{}' }
    return { exitCode: 0, stdout: '{}' }
  })
  w.chooseUpstream = true
  const answers = () => ['Manage configured upstreams', 'Codex main; dir=/fake-home/.config/model-mod/accounts/main; login=ok; models=1', 'Remove', 'Delete directory', 'Confirm deletion']
  w.answers = answers()
  const first = await $.command.run(SETUP)
  expect(first.text).toContain('logout did not complete; directory retained')
  expect(first.text).toContain('logout')
  expect(w.saved).toEqual([])
  expect(w.ran.some(argv => argv.includes('remove-home'))).toBe(false)
  credentialsRemain = false
  w.answers = answers()
  const second = await $.command.run(SETUP)
  expect(second.text).toContain('Logout failed; directory deletion was attempted')
  expect(w.ran.some(argv => argv.includes('remove-home'))).toBe(true)
})

test('manage: refusing to clear the custom model leaves settings intact', { options: CODEX_OPTIONS }, async ($, on) => {
  const w = world(on, null, CODEX_MODEL, { stdout: '', code: 0 }, () => ({ exitCode: 0, stdout: '{}' }), { ANTHROPIC_CUSTOM_MODEL_OPTION: CODEX_MODEL })
  w.failEnvName = 'ANTHROPIC_CUSTOM_MODEL_OPTION'
  w.chooseUpstream = true
  w.answers = ['Manage configured upstreams', 'Codex main; dir=/fake-home/.config/model-mod/accounts/main; login=ok; models=1', 'Remove', 'Keep directory (recommended)']
  expect((await $.command.run(SETUP)).text).toContain('previous values restored')
  expect(w.saved).toEqual([])
  expect(w.store.retiredModels).toEqual([])
})

test('manage: a failed rollback is reported', { options: CODEX_OPTIONS }, async ($, on) => {
  const w = world(on, null, CODEX_MODEL, { stdout: '', code: 0 }, () => ({ exitCode: 0, stdout: '{}' }))
  w.configValues = { codexAccounts: 'main', codexModels: 'gpt-6.1-terra' }
  let writes = 0
  w.configSet = key => key.endsWith('.codexModels') || (key.endsWith('.codexAccounts') && ++writes > 1) ? { deny: 'locked' } : undefined
  w.chooseUpstream = true
  w.answers = ['Manage configured upstreams', 'Codex main; dir=/fake-home/.config/model-mod/accounts/main; login=ok; models=1', 'Remove', 'Keep directory (recommended)']
  expect((await $.command.run(SETUP)).text).toContain('rollback failed')
})

test('manage: removing an API leaves Codex configured and does not expose the key', { options: { ...CODEX_OPTIONS, ...OPTIONS, models: LOCAL } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 }, () => ({ exitCode: 0, stdout: '{}' }))
  w.chooseUpstream = true
  w.answers = ['Manage configured upstreams', 'API 127.0.0.1; models=1; key=configured', 'Remove']
  const result = await $.command.run(SETUP)
  expect(result.text).toContain('API upstream removed')
  expect(w.questions.find(q => q.question === 'Remove this API upstream?')?.labels).toEqual(['Back', 'Remove'])
  expect(JSON.stringify(w.questions) + result.text).not.toContain(KEY)
  expect(w.saved.some(x => x.key === 'model-mod.apiKey')).toBe(false)
  expect(w.saved).toContainEqual({ key: 'model-mod.baseUrl', value: '' })
  expect(result.text).toContain("key remains in the client's secure storage")
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(KEY))), b => b.toString(16).padStart(2, '0')).join('')
  expect(Object.keys(w.store)).not.toContain('removedApiKey')
  expect(JSON.stringify(w.store)).not.toContain(KEY)
  expect(JSON.stringify(w.store)).not.toContain(digest)
  w.answers = ['Compatible API server', 'Keep (recommended)', 'Cancel, set a new key in /plugin first']
  expect((await $.command.run(SETUP)).text).toContain('set an API key in /plugin')
  expect(w.fetched).toEqual([])
  expect(w.saved.some(x => x.key.endsWith('.codexAccounts'))).toBe(false)
  await $.session.start({ cwd: '/work' } as never)
  expect((await drain($.turn.step(STEP(LOCAL)))).result.answer).toContain('not in the allowlist; use /model')
})

test('manage: API removal rollback restores settings and leaves the key untouched', { options: { ...OPTIONS, models: LOCAL } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  w.configValues = { baseUrl: OPTIONS.baseUrl, models: LOCAL }
  w.configSet = key => key.endsWith('.models') ? { deny: 'locked' } : undefined
  w.chooseUpstream = true
  w.answers = ['Manage configured upstreams', 'API 127.0.0.1; models=1; key=configured', 'Remove']
  expect((await $.command.run(SETUP)).text).toContain('previous settings restored')
  expect(w.saved).toEqual([{ key: 'model-mod.baseUrl', value: '' }, { key: 'model-mod.baseUrl', value: OPTIONS.baseUrl }])
  expect(w.store.retiredModels).toEqual([])
})

test('options: a retained key without a base URL never enables an API', { options: { ...OPTIONS, baseUrl: '' } }, async ($, on) => {
  const w = world(on, baseConfig, LOCAL, { stdout: '', code: 0 })
  await $.session.start({ cwd: '/work' } as never)
  expect((await $.command.run({ ...SETUP, command: 'model-mod:status' })).text).toContain('inactive')
  expect(w.fetched).toEqual([])
  expect(w.spawned).toEqual([])
})

test('setup: readding an API confirms the origin and reuses the stored key', { options: { ...OPTIONS, baseUrl: '' } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  w.models = [LOCAL]
  w.answers = ['Keep (recommended)', 'Use stored key', 'All (recommended)']
  expect((await $.command.run(SETUP)).text).toContain('1 local models selected')
  expect(w.questions[0]!.question).toContain('Keep the API endpoint')
  const confirmations = w.questions.filter(q => q.header === 'API key')
  expect(confirmations).toHaveLength(1)
  expect(confirmations[0]!.question).toContain(new URL(w.fetched[0]!.url).origin)
  expect(confirmations[0]!.labels).toEqual(['Cancel, set a new key in /plugin first', 'Use stored key'])
  expect(confirmations[0]!.fetchedCount).toBe(0)
  expect(new URL(w.fetched[0]!.url).hostname).toBe(new URL(OPTIONS.baseUrl).hostname)
  expect(new URL(w.fetched[0]!.url).pathname).toBe('/v1/models')
  expect(w.fetched[0]!.auth).toBe('Bearer')
  expect(w.fetched[0]!.matchesKey).toBe(true)
  expect(w.saved.some(x => x.key.endsWith('.apiKey'))).toBe(false)
})

for (const [name, answer] of [['cancel', 'Cancel, set a new key in /plugin first'], ['escape', null], ['unavailable', undefined]] as const) {
  test(`setup: ${name} of stored-key confirmation changes nothing`, { options: { ...OPTIONS, baseUrl: '' } }, async ($, on) => {
    const w = world(on, null, LOCAL, { stdout: '', code: 0 })
    w.models = [LOCAL]
    w.answers = answer === undefined ? ['Keep (recommended)'] : ['Keep (recommended)', answer]
    expect((await $.command.run(SETUP)).text).toContain('set an API key in /plugin')
    expect(w.fetched).toEqual([])
    expect(w.saved).toEqual([])
    expect(w.store).toEqual({})
  })
}

test('setup: a refused API URL can be replaced only after stored-key confirmation', { options: { ...OPTIONS, baseUrl: 'http://invalid.example?bad=1' } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  w.models = [LOCAL]
  w.answers = ['Change', 'http://localhost:9999/new', 'Use stored key', 'All (recommended)']
  expect((await $.command.run(SETUP)).text).toContain('1 local models selected')
  expect(w.questions[0]!.question).toContain('Keep the API endpoint')
  const confirmations = w.questions.filter(q => q.header === 'API key')
  expect(confirmations).toHaveLength(1)
  expect(confirmations[0]!.question).toContain('http://localhost:9999')
  expect(confirmations[0]!.fetchedCount).toBe(0)
  expect(w.fetched.map(({ url, matchesKey }) => ({ url, matchesKey }))).toEqual([{ url: 'http://localhost:9999/new/v1/models', matchesKey: true }])
})

for (const active of [false, true]) {
  test(`setup: a changed origin requires confirmation before any request (active API: ${active})`, { options: active ? OPTIONS : { ...OPTIONS, baseUrl: '' } }, async ($, on) => {
    const w = world(on, null, LOCAL, { stdout: '', code: 0 })
    w.models = [LOCAL]
    const target = active ? 'http://localhost:9999' : 'http://127.0.0.1:9999'
    w.answers = ['Change', target + '/new', 'Cancel, set a new key in /plugin first']
    expect((await $.command.run(SETUP)).text).toContain('set an API key in /plugin')
    expect(w.questions.at(-1)!.question).toContain(target)
    expect(w.fetched).toEqual([])
    expect(w.saved).toEqual([])
    expect(w.writes).toEqual([])
    expect(w.store).toEqual({})
  })
}

test('setup: a same-origin path change needs no key confirmation and retires dropped models', { options: { ...OPTIONS, models: LOCAL } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: SSE_OK, code: 0 })
  reloads(w, $, 'none')
  w.configValues = { baseUrl: OPTIONS.baseUrl, models: LOCAL }
  w.models = ['gpt-other']
  const target = OPTIONS.baseUrl + '/proxy'
  w.answers = ['Change', target, 'All (recommended)']
  expect((await $.command.run(SETUP)).text).toContain('1 local models selected')
  expect(w.fetched[0]!.url).toBe(target + '/v1/models')
  expect(w.questions.some(q => q.question.includes('stored by the client'))).toBe(false)
  await $.session.start({ cwd: '/work' } as never)
  expect((await drain($.turn.step(STEP('gpt-other')))).result.answer).toBe('local answer')
  expect(w.spawned.at(-1)!.argv).toContain(target + '/v1/messages')
  expect((await drain($.turn.step(STEP(LOCAL)))).result.answer).toContain('not in the allowlist; use /model')
  expect(w.reached).not.toContain('turn.step')
  expect(w.store.retiredModels).toContain(LOCAL)
})

test('setup: a reselected retired API model is usable without a settings reload', { options: OPTIONS }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: SSE_OK, code: 0 })
  reloads(w, $, 'alive')
  w.configValues = { baseUrl: OPTIONS.baseUrl, models: '' }
  w.store.retiredModels = [LOCAL]
  w.models = [LOCAL]
  expect((await drain($.turn.step(STEP(LOCAL)))).result.answer).toContain('not in the allowlist')
  expect((await $.command.run(SETUP)).text).toContain('1 local models selected')
  expect(w.starts).toHaveLength(0)
  expect((await drain($.turn.step(STEP(LOCAL)))).result.answer).toBe('local answer')
  expect(w.reached).not.toContain('turn.step')
})

test('setup: reserved API model entry confirms the stored key and rewrites models', { options: { ...OPTIONS, models: 'claude-sonnet-5-5' } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: '', code: 0 })
  w.models = [LOCAL]
  w.answers = ['Keep (recommended)', 'Use stored key', 'All (recommended)']
  const text = (await $.command.run(SETUP)).text
  expect(text).not.toContain('apiKey is not configured')
  expect(text).toContain('1 local models selected')
  expect(w.questions[1]!.question).toContain('stored by the client')
  expect(w.questions[1]!.question).toContain('127.0.0.1')
  expect(w.questions[1]!.fetchedCount).toBe(0)
  expect(w.saved).toContainEqual({ key: 'model-mod.models', value: '' })
})

test('manage: a file-provided API requires manual removal', async ($, on) => {
  const w = world(on, baseConfig, LOCAL, { stdout: '', code: 0 })
  w.chooseUpstream = true
  w.answers = ['Manage configured upstreams', 'API 127.0.0.1; models=1; key=configured; from configuration file', 'Remove']
  const result = await $.command.run(SETUP)
  expect(result.text).toContain('remove it from that file manually')
  expect(w.saved).toEqual([])
  expect(w.writes).toEqual([])
})

test('Codex login: device setup and manual fallback', async ($, on) => {
  let loggedIn = false
  const w = world(on, null, 'claude-sonnet-5-5', { stdout: JSON.stringify({ url: 'https://example.test/device', code: 'ABCD-EFGHI' }) + '\n', code: 0 }, argv => {
    if (argv[1] === '--version') return { exitCode: 0, stdout: argv[0] === 'python3' ? 'Python 3.12.0' : 'codex-cli 0.165.0' }
    if (argv.includes('prepare-home')) return { exitCode: 0, stdout: '{"created":true}' }
    if (argv.includes('check')) { const status = loggedIn; loggedIn = true; return { exitCode: status ? 0 : 68, stdout: '{}' } }
    if (argv.includes('models')) return { exitCode: 0, stdout: '{"models":[{"id":"gpt-6.1-terra"}]}' }
    return { exitCode: 0, stdout: '{}' }
  })
  w.chooseUpstream = true
  w.answers = ['Codex login (recommended)', 'main', 'Continue (after logging in)', 'All (recommended)']
  expect((await $.command.run(SETUP)).text).toContain('1 models configured')
  expect(w.questions.some(q => q.question.includes('https://example.test/device'))).toBe(true)
})

test('Codex login: cancelling device setup closes the child', async ($, on) => {
  const w = world(on, null, 'claude-sonnet-5-5', { stdout: JSON.stringify({ url: 'https://example.test/device', code: 'ABCD-EFGHI' }) + '\n', code: 0, hang: true }, argv => {
    if (argv[1] === '--version') return { exitCode: 0, stdout: argv[0] === 'python3' ? 'Python 3.12.0' : 'codex-cli 0.165.0' }
    if (argv.includes('prepare-home')) return { exitCode: 0, stdout: '{"created":true}' }
    if (argv.includes('check')) return { exitCode: 68, stdout: '{}' }
    return { exitCode: 0, stdout: '{}' }
  })
  w.chooseUpstream = true
  w.answers = ['Codex login (recommended)', 'main', null]
  expect((await $.command.run(SETUP)).text).toContain('login cancelled')
  expect(w.killed).toBe(1)
  expect(w.ran.some(argv => argv.includes('cleanup-home'))).toBe(true)
})

test('Codex login: late completion and expiry remain distinct from failure', async ($, on) => {
  let checks = 0
  const reply: SpawnReply = { stdout: JSON.stringify({ url: 'https://example.test/device', code: 'ABCD-EFGHI' }) + '\n', code: 0, wait: 14 * 60_000 + 30_000 }
  const w = world(on, null, 'claude-sonnet-5-5', reply, argv => {
    if (argv[1] === '--version') return { exitCode: 0, stdout: argv[0] === 'python3' ? 'Python 3.12.0' : 'codex-cli 0.165.0' }
    if (argv.includes('prepare-home')) return { exitCode: 0, stdout: '{"created":true}' }
    if (argv.includes('check')) return { exitCode: checks++ ? 0 : 68, stdout: '{}' }
    if (argv.includes('models')) return { exitCode: 0, stdout: '{"models":[{"id":"gpt-6.1-terra"}]}' }
    return { exitCode: 0, stdout: '{}' }
  })
  w.chooseUpstream = true
  w.autoContinue = true
  w.deviceAnswerDelay = 14 * 60_000
  w.answers = ['Codex login (recommended)', 'main', 'All (recommended)']
  let finished = false
  const run = $.command.run(SETUP).finally(() => { finished = true })
  for (let i = 0; i < 110 && !finished; i++) await w.clock.advance(10_000)
  expect((await run).text).toContain('1 models configured')
  expect(w.saved.some(row => row.key.endsWith('.codexAccounts'))).toBe(true)
  expect(w.questions.some(q => q.question.includes('valid for about 15 minutes'))).toBe(true)

  checks = 0; reply.hang = true; reply.wait = undefined
  w.answers = ['Codex login (recommended)', 'main']
  finished = false
  const expired = $.command.run(SETUP).finally(() => { finished = true })
  for (let i = 0; i < 120 && !finished; i++) await w.clock.advance(10_000)
  const expiredResult = await expired
  expect(expiredResult.text).toContain('device code expired; run /model-mod:setup again')
  expect(w.killed).toBe(1)
  expect(w.ran.some(argv => argv.includes('cleanup-home'))).toBe(true)

  checks = 0; reply.hang = false; reply.code = 1
  w.answers = ['Codex login (recommended)', 'main']
  expect((await $.command.run(SETUP)).text).toContain('device login failed')

  checks = 0
  reply.stdout = [JSON.stringify({ url: 'https://example.test/device', code: 'ABCD-EFGHI' }) + '\n', '{"error":{"code":"device_expired"}}\n']
  w.answers = ['Codex login (recommended)', 'main']
  expect((await $.command.run(SETUP)).text).toContain('device code expired; run /model-mod:setup again')
})

test('Codex login: unavailable device output falls back to manual login', async ($, on) => {
  const w = world(on, null, 'claude-sonnet-5-5', { stdout: '', code: 1 }, argv => {
    if (argv[1] === '--version') return { exitCode: 0, stdout: argv[0] === 'python3' ? 'Python 3.12.0' : 'codex-cli 0.165.0' }
    if (argv.includes('prepare-home')) return { exitCode: 0, stdout: '{"created":true}' }
    if (argv.includes('check')) return { exitCode: 68, stdout: '{}' }
    return { exitCode: 0, stdout: '{}' }
  })
  w.chooseUpstream = true
  w.answers = ['Codex login (recommended)', 'main']
  const out = await $.command.run(SETUP)
  expect(out.text).toContain('then run /model-mod:setup again')
  expect(out.text).toContain("CODEX_HOME='/fake-home/.config/model-mod/accounts/main' 'codex' login --device-auth")
  expect(w.ran.some(argv => argv.includes('cleanup-home'))).toBe(true)
})

test('Codex login: setup and status explain unsupported versions', { options: CODEX_OPTIONS }, async ($, on) => {
  let version = '0.164.0'
  let missing = false
  const w = world(on, null, CODEX_MODEL, { stdout: '', code: 0 }, argv => {
    if (argv[1] === '--version' && argv[0] !== 'python3' && missing) throw new Error('ENOENT')
    if (argv[1] === '--version') return { exitCode: 0, stdout: argv[0] === 'python3' ? 'Python 3.12.0' : 'codex-cli ' + version }
    if (argv.includes('prepare-home')) return { exitCode: 0, stdout: JSON.stringify({ created: false }) }
    if (argv.includes('check')) return { exitCode: 67, stdout: JSON.stringify({ pythonVersion: '3.12.0', codexVersion: version, versionStatus: 'too_old' }) }
    return { exitCode: 1, stdout: '' }
  })
  const hint = 'codex too old; upgrade to 0.165.0 or newer'
  w.chooseUpstream = true
  for (version of ['0.164.0', '0.165.0-alpha']) {
    w.answers = ['Codex login (recommended)']
    expect((await $.command.run(SETUP)).text).toContain(hint)
    expect((await $.command.run({ ...SETUP, command: 'model-mod:status' })).text).toContain(hint)
  }
  missing = true
  w.answers = ['Codex login (recommended)']
  expect((await $.command.run(SETUP)).text).toContain('codex unavailable; install Codex or configure codexBin.')
  missing = false
  version = '0.166.0'
  w.answers = ['Codex login (recommended)', 'main']
  expect((await $.command.run(SETUP)).text).toContain(hint)
})

test('Codex login: setup refuses invalid and reserved labels before login', async ($, on) => {
  const w = world(on, null, 'claude-sonnet-5-5', { stdout: '', code: 0 }, argv => {
    if (argv[1] === '--version') return { exitCode: 0, stdout: argv[0] === 'python3' ? 'Python 3.12.0' : 'codex-cli 0.165.0' }
    return { exitCode: 1, stdout: '' }
  })
  w.chooseUpstream = true
  for (const label of ['Bad_Name', 'claude-work', 'my-anthropic']) {
    w.answers = ['Codex login (recommended)', label]
    expect((await $.command.run(SETUP)).text).toBe('Codex login: invalid label; use lowercase letters, digits and hyphens (up to 32), not containing claude or anthropic; nothing changed.')
  }
  expect(w.ran.some(argv => argv.includes('prepare-home') || argv.includes('check'))).toBe(false)
  expect(w.spawned).toEqual([])
  expect(w.saved).toEqual([])
})

test('/model: PostModelSwitch applies the local window and restores it for Claude', { options: { ...OPTIONS, models: LOCAL } }, async ($, on) => {
  const w = world(on, null, 'claude-sonnet-5-5', { stdout: '', code: 0 })
  await $.command.run({ ...MODEL, args: LOCAL })
  await $.classic.PostModelSwitch({ from_model: 'claude-sonnet-5-5', to_model: LOCAL } as never)
  expect(w.envSet).toContainEqual(['CLAUDE_CODE_MAX_CONTEXT_TOKENS', '272000'])
  await $.classic.PostModelSwitch({ from_model: LOCAL, to_model: 'claude-sonnet-5-5' } as never)
  expect(w.envSet).toContainEqual(['CLAUDE_CODE_MAX_CONTEXT_TOKENS', undefined])
})

test('web_fetch classifies embedded IPv4 addresses in DNS answers', () => {
  for (const address of ['::ffff:0:127.0.0.1', '::FFFF:0:127.0.0.1', '::5efe:127.0.0.1']) {
    expect(privateAddress(address)).toBe(true)
  }
  for (const address of ['::ffff:0:8.8.8.8', '::5efe:8.8.8.8', '2001:db8::5efe:127.0.0.1']) {
    expect(privateAddress(address)).toBe(false)
  }
  expect(privateAddress('fe80::5efe:8.8.8.8')).toBe(true)
})

test('setup: a menu with more than four rows is asked page by page and Back stays reachable', { options: { ...CODEX_OPTIONS, codexAccounts: 'main,b,c,d' } }, async ($, on) => {
  const w = world(on, null, CODEX_MODEL, { stdout: '', code: 0 }, () => ({ exitCode: 0, stdout: '{}' }))
  w.chooseUpstream = true
  // The last page's "More…" wraps to the first page, so the list can be walked round more than once.
  w.answers = ['Manage configured upstreams', 'More…', 'More…', 'More…', 'Back']
  expect((await $.command.run({ ...SETUP, origin: { kind: 'bridge' } } as never)).text).toContain('no changes')
  expect(w.opened).toEqual([])
  expect(w.questions.map(q => q.header)).toEqual(['Upstream', 'Upstream 1/2', 'Upstream 2/2', 'Upstream 1/2', 'Upstream 2/2'])
  expect(w.questions[1]!.labels).toHaveLength(4); expect(w.questions[1]!.labels.at(-1)).toBe('More…')
  expect(w.questions[2]!.labels).toContain('Back'); expect(w.questions[2]!.labels.at(-1)).toBe('More…')
  expect(w.questions[3]!.labels).toEqual(w.questions[1]!.labels)
})


test('tool search honors deny rules without prompting and excludes invalid MCP names', { options: { ...OPTIONS, models: LOCAL } }, async ($, on) => {
  const w = world(on, null, LOCAL, { stdout: SSE_OK, code: 0 })
  w.toolsList = ['mcp__sample__valid', 'mcp__sample__bad.name']
  w.toolListFailsAfter = Infinity
  const tool = 'mcp__model-mod__tool_search'
  let verdict: { decision: 'allow' | 'ask' | 'deny'; reason?: string } = { decision: 'allow' }
  on('tool.check', { tool }, async () => verdict)
  const call = (query: string) => $.tool.call({ tool, query } as never)
  for (const query of ['sample', 'select:mcp__sample__valid,mcp__sample__bad.name']) {
    const response = await call(query)
    const result = JSON.stringify(response)
    if (query.startsWith('select:')) {
      const [summary, schemas] = (response as { result: string }).result.split('\n\n')
      const loadedNames = /^Loaded tools: (.*)$/m.exec(summary!)![1]!.split(', ')
      const schemaNames = schemas!.split('\n').map(line => JSON.parse(line).name)
      expect(loadedNames).toEqual(['mcp__sample__valid'])
      expect(schemaNames).toEqual(['mcp__sample__valid'])
    }
    expect(result).toContain('mcp__sample__valid')
    expect(result).not.toContain('name\\":\\"mcp__sample__bad.name')
  }
  verdict = { decision: 'ask' }
  expect(JSON.stringify(await call('sample'))).toContain('mcp__sample__valid')
  verdict = { decision: 'deny', reason: 'Tool lookup is disabled.' }
  const listCalls = w.toolListCalls
  expect(await call('sample')).toEqual({ deny: verdict.reason })
  verdict = { decision: 'deny' }
  expect(await call('sample')).toEqual({ deny: 'mcp__model-mod__tool_search is not permitted.' })
  expect(w.toolListCalls).toBe(listCalls)
  expect(w.questions).toEqual([])
})
