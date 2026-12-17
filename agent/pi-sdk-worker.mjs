import { pathToFileURL } from 'node:url'
import { sdkConfig } from './pi-sdk.mjs'
import { parseTaskTool } from '../task-tools.mjs'

const instruction = '你是发布对话的工具选择器。必须且只能调用一个提供的无参数工具，参数为 {}。禁止输出正文、JSON 文本或解释。工具只记录选择，不执行任何业务操作。'

function check(ok) {
  if (!ok) throw new Error('Pi SDK 未取得有效的单次工具选择。')
}

export function plannerInput(prompt) {
  const lines = prompt.trimEnd().split(/\r?\n/)
  check(lines.shift()?.startsWith('你是发布对话的工具选择器。'))
  const tools = new Map()
  while (lines.length) {
    const match = /^([a-z]+) — (.+)$/.exec(lines[0])
    if (!match) break
    const [, name, description] = match
    check(!tools.has(name))
    // Reject names unknown to the desk, including built-ins, before registration.
    parseTaskTool({ tools: [name] }, JSON.stringify({ tool: name }), '')
    tools.set(name, description)
    lines.shift()
  }
  check(tools.has('answer') && !lines.some(line => /^[a-z]+ — /.test(line)))
  const { current } = JSON.parse(lines.at(-1))
  check(typeof current === 'string')
  return { tools, current, text: lines.join('\n') }
}

export function modelSelection(args, { defaultProvider, defaultModel }) {
  function option(flag, fallback) {
    const index = args.indexOf(flag)
    if (index < 0) return fallback
    check(index === args.lastIndexOf(flag) && args[index + 1] && !args[index + 1].startsWith('-'))
    return args[index + 1]
  }
  const provider = option('--provider', defaultProvider)
  check(provider === defaultProvider)
  const model = option('--model', defaultModel)
  const id = model.startsWith(`${provider}/`) ? model.slice(provider.length + 1) : model
  check(id)
  return { provider, id }
}

function resources(sdk) {
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime: sdk.createExtensionRuntime() }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => instruction, getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [],
    extendResources() {}, async reload() {},
  }
}

function emptyObject(args) {
  return args && typeof args === 'object' && !Array.isArray(args) && !Object.keys(args).length
}

export async function selectTool(sdk, modelRuntime, model, input) {
  const cwd = process.cwd()
  const names = [...input.tools.keys()]
  let executed, turn
  const customTools = names.map(name => ({
    name, label: name, description: input.tools.get(name),
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute(id, args) {
      check(!executed && id && emptyObject(args))
      executed = { id, name }
      return { content: [{ type: 'text', text: name }], details: {}, terminate: true }
    },
  }))
  const { session } = await sdk.createAgentSession({
    cwd, modelRuntime, model, thinkingLevel: 'off', resourceLoader: resources(sdk),
    noTools: true, tools: names, customTools,
    sessionManager: sdk.SessionManager.inMemory(cwd),
    settingsManager: sdk.SettingsManager.inMemory({
      compaction: { enabled: false }, cacheWarming: 'off', retry: { enabled: false, provider: { maxRetries: 0 } },
    }),
  })
  try {
    const { agent } = session
    const active = session.getActiveToolNames()
    check(active.length === names.length && names.every(name => active.includes(name)))
    // End even on validation errors, unknown tools and truncated calls. No repair turn.
    agent.finishTurn = result => { turn = result; return { action: 'end' } }
    agent.beforeToolCall = async ({ assistantMessage, toolCall }) => {
      if (assistantMessage.content.filter(c => c.type === 'toolCall').length !== 1 || !emptyObject(toolCall.arguments)) {
        return { block: true, terminate: true }
      }
    }
    // Supply the complete transcript directly so even Pi's default cwd/model sections are absent.
    const timestamp = Date.now()
    await agent.prompt([
      { role: 'system', content: instruction, timestamp },
      { role: 'user', content: [{ type: 'text', text: input.text }], timestamp },
    ])
    const { message, toolResults } = turn ?? {}
    check(executed && message?.role === 'assistant' && message.stopReason === 'toolUse' && !message.errorMessage &&
      message.provider === model.provider && message.model === model.id && toolResults.length === 1)
    const calls = message.content.filter(c => c.type === 'toolCall')
    const [call] = calls, [result] = toolResults
    check(calls.length === 1 && call.id === executed.id && call.name === executed.name && emptyObject(call.arguments) &&
      result.role === 'toolResult' && result.toolCallId === call.id && result.toolName === call.name && result.isError === false)
    const text = JSON.stringify({ tool: call.name })
    // Never present a policy substitution as a model decision. The host checks the original text again.
    check(parseTaskTool({ tools: names }, text, input.current) === call.name)
    return { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', provider: model.provider,
      model: model.id, usage: message.usage, content: [{ type: 'text', text }] } }
  } finally { session.dispose() }
}

async function main() {
  const config = sdkConfig()
  check(config)
  const { provider, id } = modelSelection(process.argv.slice(2), config)
  process.stdin.setEncoding('utf8')
  let prompt = ''
  for await (const chunk of process.stdin) { prompt += chunk; check(prompt.length <= 65536) }
  const input = plannerInput(prompt)
  const sdk = await import(pathToFileURL(config.entry).href)
  check(sdk.getAgentDir() === config.agentDir)
  const runtime = await sdk.ModelRuntime.create()
  const model = runtime.getModel(provider, id)
  check(model?.provider === provider && model.id === id)
  const event = await selectTool(sdk, runtime, model, input)
  process.stdout.write(JSON.stringify(event) + '\n', () => process.exit(0))
}

if (import.meta.main) main().catch(() => {
  // SDK exceptions can contain HTTP headers or user data.
  process.stderr.write('Pi SDK 未取得有效的单次工具选择。\n', () => process.exit(1))
})
