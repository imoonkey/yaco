// Session log records of both providers, in the shape of real logs with invented
// text. Plain JS: the specs and the fake agent process both write them.
import { readFileSync } from 'node:fs'

const base64 = (path) => readFileSync(path).toString('base64')

const claudeRecord = (n, type, content) => ({
  parentUuid: n ? `uuid-${n - 1}` : null, isSidechain: false, type,
  message: { role: type, content, ...(type === 'assistant' && { id: `msg_${n}`, type: 'message', model: 'claude-fixture', stop_reason: null }) },
  uuid: `uuid-${n}`, timestamp: '2026-12-23T09:00:00.000Z', userType: 'external', cwd: '/repo', sessionId: 'fixture', version: '2.1.0', gitBranch: 'main',
})

const codexEvent = (n, payload) => ({ timestamp: '2026-12-23T09:00:00.000Z', ordinal: n, type: 'event_msg', payload })
const codexItem = (n, item) => codexEvent(n, {
  type: 'item_completed', thread_id: 'thread-1', turn_id: `turn-${n}`, item: { id: `item_${n}`, ...item }, completed_at_ms: 1,
})

const codexTokens = (n, used, window) => codexEvent(n, {
  type: 'token_count', info: { total_token_usage: { total_tokens: used * 3 }, last_token_usage: { total_tokens: used }, model_context_window: window }, rate_limits: null,
})

/** Each function takes a record number and gives the records of one event. */
export const RECORDS = {
  claude: {
    /** `text` has a mark for each image. */
    userWithImages: (n, text, paths) => [claudeRecord(n, 'user', [
      { type: 'text', text }, ...paths.map(path => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: base64(path) } })),
    ])],
    user: (n, text) => [claudeRecord(n, 'user', text)],
    /** A message through the inbox: from `yaco agent send`. */
    inbox: (n, text) => [{
      ...claudeRecord(n, 'user', `Another Claude session sent a message:\n${text}\n\nThis came from another Claude session — not typed by your user.`),
      isMeta: true, origin: { kind: 'peer', from: 'unknown' },
    }],
    /** A message of the `SendMessage` tool of another session. */
    peer: (n, name, body) => [{
      ...claudeRecord(n, 'user', `Another Claude session sent a message:\n<cross-session-message from="uds:/s" from-name="${name}">\n${body}\n</cross-session-message>`),
      isMeta: true, origin: { kind: 'peer', from: 'uds:/s', name, body },
    }],
    assistant: (n, text) => [claudeRecord(n, 'assistant', [{ type: 'text', text }])],
    run: (n, command, output, failed = false) => [
      claudeRecord(n, 'assistant', [{ type: 'tool_use', id: `toolu_${n}`, name: 'Bash', input: { command } }]),
      claudeRecord(n, 'user', [{ type: 'tool_result', tool_use_id: `toolu_${n}`, content: failed ? `Exit code 1\n${output}` : output, is_error: failed }]),
    ],
    /** What the log has of a command while it runs: Codex logs it only at its end. */
    running: (n, command) => [claudeRecord(n, 'assistant', [{ type: 'tool_use', id: `toolu_${n}`, name: 'Bash', input: { command } }])],
    /** The agent looks at a picture on the disk. */
    look: (n, path) => [
      claudeRecord(n, 'assistant', [{ type: 'tool_use', id: `toolu_${n}`, name: 'Read', input: { file_path: path } }]),
      claudeRecord(n, 'user', [{ type: 'tool_result', tool_use_id: `toolu_${n}`, content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: base64(path) } }] }]),
    ],
    edit: (n, path, before, after) => [
      claudeRecord(n, 'assistant', [{ type: 'tool_use', id: `toolu_${n}`, name: 'Edit', input: { file_path: path, old_string: before, new_string: after } }]),
      {
        ...claudeRecord(n, 'user', [{ type: 'tool_result', tool_use_id: `toolu_${n}`, content: `The file ${path} has been updated.` }]),
        toolUseResult: {
          filePath: path, oldString: before, newString: after, originalFile: before, userModified: false, replaceAll: false,
          structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [`-${before}`, `+${after}`] }],
        },
      },
    ],
    /** Questions in a dialog, and what the user chose. */
    answered: (n, questions, answers) => [
      claudeRecord(n, 'assistant', [{ type: 'tool_use', id: `toolu_${n}`, name: 'AskUserQuestion', input: { questions } }]),
      { ...claudeRecord(n, 'user', [{ type: 'tool_result', tool_use_id: `toolu_${n}`, content: 'The user answered.' }]), toolUseResult: { questions, answers } },
    ],
    /** The agent goes to `cwd`, runs a command there and says `text`. */
    workIn: (n, cwd, text) => [
      { ...claudeRecord(n, 'assistant', [{ type: 'tool_use', id: `toolu_${n}`, name: 'Bash', input: { command: 'ls' } }]), cwd },
      claudeRecord(n, 'user', [{ type: 'tool_result', tool_use_id: `toolu_${n}`, content: 'ok' }]),
      { ...claudeRecord(n, 'assistant', [{ type: 'text', text }]), cwd },
    ],
    turnEnd: (n, durationMs) => [{ ...claudeRecord(n, 'user', ''), type: 'system', message: undefined, subtype: 'turn_duration', durationMs, isMeta: false }],
    recap: (n, text) => [{ ...claudeRecord(n, 'user', ''), type: 'system', message: undefined, subtype: 'away_summary', content: text, isMeta: false }],
    /** An answer with what the log says about the state of the session. */
    answer: (n, text, { model, effort, used, bypass }) => {
      const record = claudeRecord(n, 'assistant', [{ type: 'text', text }])
      const mode = bypass === undefined ? [] : [{ type: 'permission-mode', permissionMode: bypass ? 'bypassPermissions' : 'default', sessionId: 'fixture' }]
      return [...mode, { ...record, effort, message: { ...record.message, model, usage: { input_tokens: 2, cache_creation_input_tokens: 998, cache_read_input_tokens: used - 1000, output_tokens: 5 } } }]
    },
    compacted: (n) => [{ ...claudeRecord(n, 'user', ''), type: 'system', message: undefined, subtype: 'compact_boundary', content: 'Conversation compacted', isMeta: false }],
    interrupted: (n) => [claudeRecord(n, 'user', [{ type: 'text', text: '[Request interrupted by user]' }])],
    subagentStart: (n, { id, name }) => [
      claudeRecord(n, 'assistant', [{ type: 'tool_use', id: `toolu_${n}`, name: 'Agent', input: { description: name, prompt: `Do ${name}`, subagent_type: 'Explore' } }]),
      {
        ...claudeRecord(n, 'user', [{ type: 'tool_result', tool_use_id: `toolu_${n}`, content: [{ type: 'text', text: 'Async agent launched successfully.' }] }]),
        toolUseResult: { isAsync: true, status: 'async_launched', agentId: id, description: name, prompt: `Do ${name}` },
      },
    ],
    subagentEnd: (n, { id, name, start, failed }) => [claudeRecord(n, 'user', [
      '<task-notification>', `<task-id>${id}</task-id>`, `<tool-use-id>toolu_${start}</tool-use-id>`, `<status>${failed ? 'failed' : 'completed'}</status>`,
      `<summary>Agent "${name}" ${failed ? 'failed: limit' : 'finished'}</summary>`, '<result>The result text</result>', '<usage><duration_ms>65000</duration_ms></usage>', '</task-notification>',
    ].join('\n'))],
  },
  codex: {
    userWithImages: (n, text, paths) => [{
      ...codexEvent(n, { type: 'message', role: 'user', content: paths.map(path => ({ type: 'input_image', image_url: `data:image/png;base64,${base64(path)}` })) }),
      type: 'response_item',
    }, codexItem(n, { type: 'UserMessage', client_id: `c-${n}`, content: [
      ...paths.map(path => ({ type: 'local_image', path })), { type: 'text', text, text_elements: [] },
    ] })],
    user: (n, text) => [codexItem(n, { type: 'UserMessage', client_id: `c-${n}`, content: [{ type: 'text', text, text_elements: [] }] })],
    assistant: (n, text) => [codexItem(n, { type: 'AgentMessage', content: [{ type: 'Text', text }], phase: 'final_answer' })],
    /** `request_user_input_async`: the agent goes on. */
    askAside: (n, questions) => [codexItem(n, {
      type: 'AgentMessage', phase: 'final_answer', delivery: 'async', questions,
      content: [{ type: 'Text', text: questions.map(({ title, options }) => [title, ...(options ?? []).map(o => `- ${o}`)].join('\n')).join('\n\n') }],
    })],
    run: (n, command, output, failed = false) => [codexItem(n, {
      type: 'CommandExecution', process_id: `${n}`, command: ['/bin/bash', '-lc', command], cwd: '/repo',
      parsed_cmd: [{ type: 'unknown', cmd: command }], source: 'unified_exec_startup',
      status: failed ? 'failed' : 'completed', aggregated_output: output, exit_code: failed ? 1 : 0, duration: { secs: 1, nanos: 0 },
    })],
    running: () => [],
    look: (n, path) => [
      codexItem(n, { type: 'ImageView', path }),
      { ...codexEvent(n, { type: 'custom_tool_call_output', output: [{ type: 'input_image', image_url: `data:image/png;base64,${base64(path)}` }] }), type: 'response_item' },
    ],
    edit: (n, path, before, after) => [codexItem(n, {
      type: 'FileChange', status: 'completed', stdout: 'Success. Updated the following files.', stderr: '',
      changes: { [path]: { type: 'update', unified_diff: `@@ -1 +1 @@\n-${before}\n+${after}\n`, move_path: null } },
    })],
    workIn: (n, cwd, text) => [
      codexItem(n, {
        type: 'CommandExecution', process_id: `${n}`, command: ['/bin/bash', '-lc', 'ls'], cwd: `file://${cwd}`,
        status: 'completed', aggregated_output: 'ok', exit_code: 0, duration: { secs: 1, nanos: 0 },
      }),
      codexItem(n, { type: 'AgentMessage', content: [{ type: 'Text', text }], phase: 'final_answer' }),
    ],
    /** In the log before the end of its turn. */
    plan: (n, turn, text) => [codexEvent(n, { type: 'item_completed', turn_id: turn, item: { type: 'Plan', id: `plan-${n}`, text } })],
    turnEnd: (n, durationMs) => [codexEvent(n, { type: 'task_complete', turn_id: `turn-${n}`, last_agent_message: null, duration_ms: durationMs })],
    answer: (n, text, { model, effort, used, window, bypass }) => [
      {
        ...codexEvent(n, {
          turn_id: `turn-${n}`, cwd: '/repo', model, effort,
          ...(bypass !== undefined && { approval_policy: bypass ? 'never' : 'on-request', sandbox_policy: { type: bypass ? 'danger-full-access' : 'workspace-write' } }),
        }),
        type: 'turn_context',
      },
      codexItem(n, { type: 'AgentMessage', content: [{ type: 'Text', text }], phase: 'final_answer' }),
      codexTokens(n, used, window),
    ],
    compacted: (n, used, window) => [codexTokens(n, used, window), codexItem(n, { type: 'ContextCompaction' })],
    interrupted: (n) => [codexEvent(n, { type: 'turn_aborted', turn_id: `turn-${n}`, reason: 'interrupted' })],
    subagentStart: (n, { id, name }) => [codexItem(n, { type: 'SubAgentActivity', kind: 'started', agent_thread_id: id, agent_path: `/root/${name}` })],
    subagentEnd: (n, { id, name, failed }) => [codexItem(n, { type: 'SubAgentActivity', kind: failed ? 'interrupted' : 'completed', agent_thread_id: id, agent_path: `/root/${name}` })],
  },
}

export const toLines = (records) => records.map((record) => `${JSON.stringify(record)}\n`).join('')
