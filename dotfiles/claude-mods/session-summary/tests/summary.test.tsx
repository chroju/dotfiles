import { describe, expect, mock, test } from 'claude-code/testing'

import {
  clock,
  createdIn,
  anchorIn,
  capIssues,
  mergeIssues,
  applyPlan,
  promptOfRow,
  promptsOfRows,
  summaryPrompt,
  trimHistory,
  badgeSvg,
  checksSvg,
  decisionsOf,
  describeChecks,
  dotSvg,
  failedChecks,
  finishRunning,
  firstQuestion,
  isIssueCreate,
  isPrCreate,
  issueRefs,
  issueSvg,
  mergePrs,
  modeOf,
  placeNotes,
  parseSummary,
  prRefs,
  prStateOf,
  reviewOf,
  ringSvg,
  slugOf,
  span,
  summarizeChecks,
  usd,
  waitingOf,
} from '../hooks/register'

const PANE = {
  plugin: 'session-summary',
  component: 'Pane',
  requestId: 'session-summary',
  props: {
    title: 'Summary',
    isFocused: false,
    bodyColumns: 50,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const PR_URL = 'https://github.com/chroju/dotfiles/pull/33'
const TYPED = { wait: false, origin: { kind: 'composer' } } as const
const USAGE = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

// What the engine raises once Bash has run: the mod reads PRs and issues there
type Raise = { classic: { PostToolUse: (e: never) => Promise<unknown> } }
const bash = ($: unknown, command: string, stdout: string) =>
  ($ as Raise).classic.PostToolUse({
    tool_name: 'Bash',
    tool_input: { command },
    tool_response: { stdout, stderr: '', interrupted: false },
    tool_use_id: `b${command.length}`,
  } as never)

const ran = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})
const THREADS = { data: { repository: { pullRequest: { reviewThreads: { nodes: [{ isResolved: false }, { isResolved: true }] } } } } }
// What git and the review-thread query answer; undefined for any other command
const beside = (argv: readonly string[]) =>
  argv[0] === 'git'
    ? ran(argv.includes('remote') ? 'git@github.com:chroju/dotfiles.git\n' : 'main\n')
    : argv[0] === 'gh' && argv[1] === 'api'
      ? ran(JSON.stringify(THREADS))
      : undefined

// The parts of the summarizer's prompt: this turn's prompts, and the ones before
const between = (text: string | undefined, from: string, to: string): string =>
  (text ?? '').split(from)[1]?.split(to)[0] ?? ''
const thisTurn = (text: string | undefined) => between(text, '# 今回のターンのユーザーの発言', '# 今回のターンのアシスタント')
const beforeIt = (text: string | undefined) => between(text, '# ユーザーのこれまでの発言', '# これまでの経過')

describe('pure parts', () => {
  test('a PR is found in the output of gh pr create alone', async () => {
    expect(isPrCreate('gh pr create --fill')).toBe(true)
    expect(isPrCreate('cd x && gh  pr  create -t a')).toBe(true)
    expect(isPrCreate('gh pr view 3')).toBe(false)
    expect(isPrCreate('grep -l "gh pr create" *.jsonl')).toBe(false)
    expect(isPrCreate("python3 - <<'EOF'\nif 'gh pr create' in text: print(text)\nEOF")).toBe(false)
    expect(isPrCreate('git push -q\n  gh pr create --fill 2>&1 | tail -3')).toBe(true)
    expect(isPrCreate('(cd x; gh pr create)')).toBe(true)
    expect(isPrCreate('git push && gpr')).toBe(true)
    expect(isPrCreate('echo gpr.txt; ls mygpr')).toBe(false)
    const found = prRefs(`Creating pull request\n${PR_URL}\n${PR_URL}\nhttps://github.com/o/r/issues/2`)
    expect(found).toEqual([
      { url: PR_URL, repo: 'chroju/dotfiles', number: 33, state: 'open', checks: { pass: 0, fail: 0, pending: 0 } },
    ])
    expect(mergePrs(found, found)).toEqual(found)
  })

  test('a transcript row is read as the words or the command it records', async () => {
    expect(promptOfRow('<system-reminder>rules</system-reminder>\nペインがほしい')).toBe('ペインがほしい')
    expect(promptOfRow('<command-message>commit</command-message>\n<command-name>/commit</command-name>\n<command-args>main</command-args>')).toBe('/commit main')
    expect(promptOfRow('<command-name>/review-request</command-name>')).toBe('/review-request')
    expect(
      promptOfRow(
        '<local-command-caveat>ran locally</local-command-caveat>\n<command-name>/model</command-name>\n<local-command-stdout>ok</local-command-stdout>\n続きをお願い',
      ),
    ).toBe('続きをお願い')
    expect(promptOfRow('<command-name>/model</command-name><local-command-stdout>ok</local-command-stdout>')).toBe('')
    expect(promptOfRow('Base directory for this skill: /tmp/skill\n\n# Skill')).toBe('')
    expect(promptOfRow('<task-notification>\nmods reloaded\n</task-notification>')).toBe('')
    expect(promptOfRow('Another Claude session sent a message: <agent-message>hi</agent-message>')).toBe('')
  })

  test('the prompts of a transcript are the ones the person typed', async () => {
    const digest = 'This session is being continued from a previous conversation that ran out of context.'
    expect(
      promptsOfRows([
        'ペインがほしい',
        'Base directory for this skill: /tmp/skill',
        '<task-notification>mods reloaded</task-notification>',
        '<local-command-caveat>ran locally</local-command-caveat>',
        '<command-name>/autocompact</command-name>\n<command-args>auto all</command-args>',
        '<command-name>/commit</command-name>\n<command-args>main</command-args>',
        digest,
        '目的を解釈して書き直してほしい',
      ]),
    ).toEqual(['ペインがほしい', '/commit main', '目的を解釈して書き直してほしい'])
    // A compacted conversation that holds nothing older opens on its summary
    const compacted = promptsOfRows([digest, '続きをお願い'])
    expect(compacted[0]).toMatch(/^\(これより前の会話の要約\) This session/)
    expect(compacted[1]).toBe('続きをお願い')

    const many = Array.from({ length: 12 }, (_, i) => `p${i + 1}`)
    expect(trimHistory(many)).toEqual(['p1', 'p6', 'p7', 'p8', 'p9', 'p10', 'p11', 'p12'])
    expect(trimHistory(['a', 'b'])).toEqual(['a', 'b'])
  })

  test('the summarizer is shown the first prompt as an entry, never as the goal', async () => {
    const base = {
      goal: 'ペインがほしい',
      isGoalSummarized: false,
      progress: [],
      steps: [],
      prs: [],
      rejected: [],
      issues: [],
      decisions: [],
      prompts: [],
      history: [],
      turns: 0,
      workedMs: 0,
      isWorking: false,
      isSummarizing: false,
      isClosed: false,
    }
    const first = summaryPrompt(base, [{ at: 1, text: 'ペインがほしい' }], '作りました', 'dotfiles')
    expect(first).not.toMatch(/現在の目的\(/)
    expect(first).not.toMatch(/"change"/)
    expect(first).toMatch(/# 作業場所\ndotfiles/)
    const later = summaryPrompt(
      { ...base, goal: 'ペインで状況が分かるようにする', isGoalSummarized: true, history: ['ペインがほしい'] },
      [{ at: 2, text: '目的を解釈してほしい' }],
      '直しました',
    )
    expect(later).toMatch(/1\. ペインがほしい/)
    expect(later).toMatch(/# 現在の目的\(前回あなたが書いたもの\)\nペインで状況が分かるようにする/)
    expect(later).toMatch(/"change"/)
    expect(later).not.toMatch(/# 作業場所/)

    // Each line is shown under its turn, and the reply is asked for the same
    const numbered = summaryPrompt(
      { ...base, turns: 3, progress: [{ text: 'ペインを作った', turn: 1, row: 'a' }] },
      [{ at: 3, text: '色を直して' }],
      '直しました',
    )
    expect(numbered).toMatch(/- \[ターン1\] ペインを作った/)
    expect(numbered).toMatch(/今回のターンは 3/)
    expect(numbered).toMatch(/\{"turn": 3, "text": "経過"\}/)
  })

  test('a line of the progress keeps the row of the turn it tells of', async () => {
    const before = [
      { text: 'ペインを作った', turn: 1, row: 'a' },
      { text: 'PRを出した', turn: 2, row: 'b' },
    ]
    expect(
      placeNotes(
        [{ text: 'ペインを作りPRを出した', turn: 2 }, { text: '色を直した', turn: 3 }, { text: '番号なし' }, { text: '先の番号', turn: 9 }],
        before,
        3,
        'c',
      ),
    ).toEqual([
      { text: 'ペインを作りPRを出した', turn: 2, row: 'b' },
      { text: '色を直した', turn: 3, row: 'c' },
      { text: '番号なし', turn: 3, row: 'c' },
      { text: '先の番号', turn: 3, row: 'c' },
    ])
    // A line returned as it was keeps its turn, whatever number is missing
    expect(placeNotes([{ text: 'ペインを作った' }], before, 3, 'c')).toEqual([{ text: 'ペインを作った', turn: 1, row: 'a' }])
    expect(placeNotes([{ text: '行なし', turn: 3 }], before, 3)).toEqual([{ text: '行なし', turn: 3 }])
  })

  test('issues, the repository and the figures are read from plain text', async () => {
    expect(isIssueCreate('gh issue create -t a')).toBe(true)
    expect(isIssueCreate('grep "gh issue create" x')).toBe(false)
    expect(issueRefs('https://github.com/o/r/issues/7 と o/r#8 と #9 を見て', 'chroju/dotfiles')).toEqual([
      { url: 'https://github.com/o/r/issues/7', repo: 'o/r', number: 7 },
      { url: 'https://github.com/o/r/issues/8', repo: 'o/r', number: 8, isGuess: true },
      { url: 'https://github.com/chroju/dotfiles/issues/9', repo: 'chroju/dotfiles', number: 9, isGuess: true },
    ])
    expect(issueRefs('#9 を見て')).toEqual([])
    expect(issueRefs('https://github.com/o/r/pull/7 color: #333333a', 'o/r')).toEqual([])
    expect(slugOf('git@github.com:chroju/dotfiles.git\n')).toBe('chroju/dotfiles')
    expect(slugOf('https://github.com/chroju/dotfiles')).toBe('chroju/dotfiles')
    expect(slugOf('ssh://git@github.com/chroju/dot.files.git')).toBe('chroju/dot.files')
    expect(slugOf('git@gitlab.com:a/b.git')).toBeUndefined()
    expect([span(900), span(59_000), span(5 * 60_000), span(125 * 60_000)]).toEqual(['1s', '59s', '5m', '2h05m'])
    expect([usd(undefined), usd(0.456), usd(12.34), usd(123.4)]).toEqual(['–', '$0.46', '$12.3', '$123'])
    // Local time, with the date
    expect([clock(new Date(2026, 11, 4, 9, 5).getTime()), clock(undefined), clock(Number.NaN)]).toEqual(['12/4 09:05', undefined, undefined])
  })

  test('what a turn created is read off its Bash rows', async () => {
    const issue = 'https://github.com/chroju/dotfiles/issues/14'
    const use = (command: string, extra: object) => ({ tool_use_id: command, tool: 'Bash', input: { command }, ...extra })
    const rows = [
      {
        role: 'assistant',
        text: '',
        toolUses: [
          use('gh pr create --fill', { result: { stdout: `${PR_URL}\n`, stderr: '' }, text: `${PR_URL}\n` }),
          // Read as the model read it when the record kept no stdout
          use('gh issue create -t x', { result: { stdout: '' }, text: `${issue}\n` }),
          use('gh pr view 34', { text: 'https://github.com/chroju/dotfiles/pull/34' }),
          use('gh pr create --fill --head x', { isError: true, text: 'https://github.com/chroju/dotfiles/pull/35' }),
          { tool_use_id: 'r', tool: 'Read', input: { command: 'gh pr create' }, text: 'https://github.com/chroju/dotfiles/pull/36' },
        ],
      },
    ]
    const created = createdIn(rows)
    expect(created.prs.map(pr => pr.url)).toEqual([PR_URL])
    expect(created.issues.map(i => i.url)).toEqual([issue])
    expect(createdIn([]).prs).toEqual([])
  })

  test('a command run under variables is still the command', async () => {
    expect(isPrCreate('GH_TOKEN=x gh pr create --fill')).toBe(true)
    expect(isPrCreate('cd a && GH_HOST=h GH_REPO=o/r gh pr create')).toBe(true)
    expect(isPrCreate('echo A=1 gh pr create')).toBe(false)
    expect(isIssueCreate('GH_REPO=o/r gh issue create -t a')).toBe(true)
    expect(isIssueCreate('echo "GH_REPO=o/r gh issue create"')).toBe(false)
  })

  test('an issue is listed once, and a guess never pushes out one that is known', async () => {
    const at = (n: number, isGuess?: true) => ({
      url: `https://github.com/o/r/issues/${n}`,
      repo: 'o/r',
      number: n,
      ...(isGuess ? { isGuess } : {}),
    })
    // The same one twice in what is added
    expect(mergeIssues([], [at(1), at(1), at(2)])).toEqual([at(1), at(2)])
    // A URL settles what a `#12` only guessed, where the guess stood
    expect(mergeIssues([at(1, true), at(2)], [at(1)])).toEqual([at(1), at(2)])
    expect(mergeIssues([at(1)], [at(1, true)])).toEqual([at(1)])
    const guesses = Array.from({ length: 12 }, (_, i) => at(100 + i, true))
    const merged = mergeIssues([at(1), at(2)], guesses)
    expect(merged.filter(issue => issue.isGuess !== true)).toEqual([at(1), at(2)])
    expect(merged.filter(issue => issue.isGuess === true).length).toBe(8)
    expect(capIssues(Array.from({ length: 10 }, (_, i) => at(i))).map(issue => issue.number)).toEqual([2, 3, 4, 5, 6, 7, 8, 9])
  })

  test('the row of a turn is its first tool call the conversation shows', async () => {
    const use = (tool: string, id: string) => ({ tool, tool_use_id: id })
    const rows = [
      { role: 'user', text: '前の依頼', uuid: 'u0', toolUses: [] },
      { role: 'assistant', text: '', uuid: 'a0', toolUses: [use('Bash', 'old')] },
      { role: 'user', text: '色を直して', uuid: 'u1', toolUses: [] },
      { role: 'assistant', text: '', uuid: 'a1', toolUses: [use('mcp__ccd_turn__update_plan', 'plan'), use('Read', 'read')] },
      { role: 'user', text: '', uuid: 'r1', toolUses: [], toolResults: [{}] },
      { role: 'assistant', text: '直しました', uuid: 'a2', toolUses: [use('mcp__ccd_turn__wrap_up', 'wrap')] },
    ]
    // Read from the newest: the turn is what follows the last prompt
    expect(anchorIn(rows, false)).toBe('read')
    // Read from where the turn before ended: every row is the turn's
    expect(anchorIn(rows.slice(3), true)).toBe('read')
    // No tool call the conversation shows: the prompt that began it
    expect(anchorIn([rows[2], { ...rows[5], toolUses: [use('mcp__ccd_turn__wrap_up', 'wrap')] }] as never, true)).toBe('u1')
    // A turn nobody typed for, read whole, is not the turn before it
    const unasked = [
      { role: 'user', text: '<task-notification>done</task-notification>', uuid: 'n1', toolUses: [] },
      { role: 'assistant', text: '', uuid: 'a3', toolUses: [use('Bash', 'new')] },
    ]
    expect(anchorIn(unasked, true)).toBe('new')
    expect(anchorIn([unasked[0]] as never, true)).toBe('n1')
    expect(anchorIn([], true)).toBeUndefined()
  })

  test('a question dialog gives a decision, a wrap-up what the person is asked', async () => {
    const input = { questions: [{ question: 'どの方法で要約しますか？', header: '要約の作り方' }, { question: '色は？' }] }
    expect(firstQuestion(input)).toBe('どの方法で要約しますか？')
    expect(firstQuestion({})).toBe('質問')
    expect(decisionsOf(input, { answers: { 'どの方法で要約しますか？': ' Haikuで要約 ', '色は？': '橙', 空: '' } }, 'tu1')).toEqual([
      { header: '要約の作り方', answer: 'Haikuで要約', row: 'tu1' },
      { header: '色は？', answer: '橙', row: 'tu1' },
    ])
    expect(decisionsOf(input, undefined)).toEqual([])
    expect(waitingOf({ recap: 'r', ask: ' コミットしますか？ ', actions: [{ label: 'コミットして' }, { action: 'commit' }] })).toEqual({
      text: 'コミットしますか？',
      options: ['コミットして'],
    })
    expect(waitingOf({ recap: 'r' })).toBeUndefined()
    expect(modeOf({ isWorking: true, waiting: { text: 'q', options: [] } })).toBe('working')
    expect(modeOf({ isWorking: true, question: 'q' })).toBe('waiting')
    expect(modeOf({ isWorking: false, waiting: { text: 'q', options: [] } })).toBe('waiting')
    expect(modeOf({ isWorking: false })).toBe('idle')
  })

  test('the plan tool replaces the list or moves within it', async () => {
    const listed = applyPlan([], {
      items: [
        { content: 'a', status: 'in_progress' },
        { content: 'b', status: 'pending' },
        { content: 'c', status: 'pending' },
      ],
    })
    expect(listed.map(step => step.status)).toEqual(['in_progress', 'pending', 'pending'])
    const advanced = applyPlan(listed, { advance: true })
    expect(advanced.map(step => step.status)).toEqual(['completed', 'in_progress', 'pending'])
    const jumped = applyPlan(advanced, { done: [2], start: 3 })
    expect(jumped.map(step => step.status)).toEqual(['completed', 'completed', 'in_progress'])
    expect(finishRunning(jumped).every(step => step.status === 'completed')).toBe(true)
  })

  test('the summarizer reply is read leniently and bounded', async () => {
    const reply = '```json\n{"goal": " ペインを作る ", "progress": ["a", "", 3, "b"]}\n```'
    expect(parseSummary(reply)).toEqual({ goal: 'ペインを作る', progress: [{ text: 'a' }, { text: 'b' }], isSameAim: false })
    expect(parseSummary('{"progress": [{"turn": 2, "text": " x "}, {"turn": "3", "text": "y"}, {"turn": 1}]}')?.progress).toEqual([
      { text: 'x', turn: 2 },
      { text: 'y' },
    ])
    expect(parseSummary('{"reading": "r", "change": "なし", "goal": "g", "progress": []}')?.isSameAim).toBe(true)
    expect(parseSummary('{"change": "広がった", "goal": "g"}')?.isSameAim).toBe(false)
    expect(parseSummary('{"progress": ["1","2","3","4","5","6","7","8"]}')?.progress.map(note => note.text)).toEqual(['3', '4', '5', '6', '7', '8'])
    expect(parseSummary('sorry')).toBeUndefined()
    expect(parseSummary('{"goal": 1}')).toBeUndefined()
  })

  test('PR state, review and checks are read from gh', async () => {
    expect(prStateOf('MERGED', false)).toBe('merged')
    expect(prStateOf('CLOSED', true)).toBe('closed')
    expect(prStateOf('OPEN', true)).toBe('draft')
    expect(prStateOf('OPEN', false)).toBe('open')
    expect(reviewOf('APPROVED')).toBe('approved')
    expect(reviewOf('')).toBeUndefined()
    const checks = summarizeChecks([
      { status: 'COMPLETED', conclusion: 'SUCCESS' },
      { status: 'IN_PROGRESS', conclusion: '' },
      { state: 'FAILURE' },
    ])
    expect(checks).toEqual({ pass: 1, fail: 1, pending: 1 })
    expect(describeChecks(checks)).toEqual({ text: 'CI 1件失敗', color: 'error' })
    expect(describeChecks({ pass: 1, fail: 0, pending: 1 })).toEqual({ text: 'CI 実行中 1/2', color: 'warning' })
    expect(describeChecks({ pass: 2, fail: 0, pending: 0 })).toEqual({ text: 'CI 通過 2/2', color: 'success' })
    expect(describeChecks({ pass: 0, fail: 0, pending: 0 })).toEqual({ text: 'CI なし' })
  })

  test('every drawing is one closed svg', async () => {
    const drawings = [
      ringSvg('working'),
      ringSvg('waiting'),
      ringSvg('idle'),
      issueSvg('open'),
      issueSvg('closed'),
      issueSvg(undefined),
      badgeSvg('open'),
      badgeSvg('draft'),
      badgeSvg('merged'),
      badgeSvg('closed'),
      checksSvg({ pass: 0, fail: 0, pending: 0 }),
      checksSvg({ pass: 2, fail: 1, pending: 1 }),
      dotSvg(true),
      dotSvg(false),
    ]
    for (const drawing of drawings) {
      expect(drawing.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
      expect(drawing.endsWith('</svg>')).toBe(true)
      expect(drawing.includes('NaN')).toBe(false)
    }
    // Only a running turn turns the ring
    expect(ringSvg('working')).toMatch(/animateTransform/)
    expect(ringSvg('idle')).not.toMatch(/animate/)
    expect(failedChecks([{ name: 'lint', conclusion: 'FAILURE', status: 'COMPLETED' }, { context: 'ci/build', state: 'ERROR' }, { name: 'test', conclusion: 'SUCCESS', status: 'COMPLETED' }, { name: 'lint', conclusion: 'FAILURE', status: 'COMPLETED' }])).toEqual(['lint', 'ci/build'])
  })
})

describe('the pane', () => {
  test('a session fills the pane, on every surface', async ($, on) => {
    const clock = mock.clock(on, { now: Date.UTC(2026, 11, 1, 9, 0) })
    const asked: string[] = []
    on('command.register', () => ({ value: { command: 'session-summary' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('session.messages', () => ({ value: [] }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('tool.call', (_, e) =>
      e.tool === 'AskUserQuestion'
        ? ({ result: { answers: { 'どの方法で要約しますか？': 'Haikuで要約' } }, text: 'ok' } as never)
        : { result: {}, text: 'ok' },
    )
    on('classic.PostToolUse', () => ({}))
    on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: [], cost: { usd: 1.234 } } }) as never)
    on('session.cwd', () => ({ value: '/work/dotfiles' }))
    on('process.run', (_, e) => beside(e.argv) ?? ({
      value: {
        exitCode: 0,
        stdout: JSON.stringify({
          title: 'feat(claude): add the summary pane',
          state: 'OPEN',
          isDraft: false,
          reviewDecision: 'APPROVED',
          statusCheckRollup: [
            { status: 'COMPLETED', conclusion: 'SUCCESS' },
            { status: 'COMPLETED', conclusion: 'SUCCESS' },
          ],
          additions: 120,
          deletions: 4,
          mergeable: 'CONFLICTING',
        }),
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }))
    on('model.complete', (_, e) => {
      asked.push(e.prompt)
      return {
        value: {
          isAnswered: true,
          text: '{"goal": "右側のペインにセッションの要約を出す", "progress": [{"turn": 1, "text": "modの仕様を確認"}, {"turn": 1, "text": "ペインを実装してPRを作成"}]}',
          usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
      }
    })

    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.prompt.submit({ text: 'セッションサマリのペインがほしい', ...TYPED })
    await $.prompt.submit({ text: 'バックグラウンドのタスクが終わりました', wait: false, origin: { kind: 'task-notification' } })
    await $.tool.call({
      tool: 'mcp__ccd_turn__update_plan',
      items: [
        { content: '仕様を確認する', status: 'completed' },
        { content: '実装する', status: 'in_progress' },
        { content: '検証する', status: 'pending' },
      ],
    } as never)
    await $.tool.call({
      tool: 'AskUserQuestion',
      questions: [{ question: 'どの方法で要約しますか？', header: '要約の作り方', options: [], multiSelect: false }],
    })
    await bash($, 'gh pr create --fill', `${PR_URL}\n`)
    await $.tool.call({
      tool: 'mcp__ccd_turn__wrap_up',
      recap: 'done',
      ask: 'コミットしますか？',
      actions: [{ label: 'コミットして' }, { label: 'まだ' }],
    } as never)
    await $.turn.complete({
      answer: 'ペインを実装してPRを作成しました。',
      durationMs: 1000,
      isAborted: false,
      turnId: 't1',
      reason: 'answer',
    })
    await clock.settle()

    expect(asked.length).toBe(1)
    expect(asked[0]).toMatch(/セッションサマリのペインがほしい/)
    expect(asked[0]).toMatch(/\[x\] 実装する/)
    expect(asked[0]).not.toMatch(/バックグラウンドのタスク/)

    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, surface })
      expect((await ui.find({ type: 'Text', text: /右側のペインに/ }))?.text).toBe('右側のペインにセッションの要約を出す')
      expect(await ui.find({ type: 'Text', text: /ペインを実装してPRを作成/ })).toBeDefined()
      // The task list feeds the summarizer; the pane does not draw it
      expect(await ui.find({ type: 'Text', text: /^実装する$/ })).toBeUndefined()
      expect(await ui.find({ type: 'Text', text: /feat\(claude\): add the summary pane/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /chroju\/dotfiles#33/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /CI 通過 2\/2/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /承認済み/ })).toBeDefined()
      // What the PR still needs
      expect((await ui.find({ type: 'Text', text: /コンフリクト/ }))?.text).toBe('⚠ コンフリクトあり ・ 未解決のレビューコメント 1件')
      // Where the work happens, what it took, what was decided, what is asked
      expect((await ui.find({ type: 'Text', text: /^chroju\/dotfiles$/ }))?.text).toBe('chroju/dotfiles')
      expect(await ui.find({ type: 'Text', text: /^⎇ main$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^1s$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^\$1\.23$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^要約の作り方$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^あなたの返答待ち$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^コミットしますか？$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^コミットして \/ まだ$/ })).toBeDefined()
      await ui.unmount()
    }

    const widget = await $.ui.mount({ ...PANE, props: { ...PANE.props, placement: 'widget' }, surface: 'desktop' })
    expect((await widget.find({ type: 'Text', text: /ターン/ }))?.text).toBe('返答待ち ・ 1ターン ・ PR 1')
    await widget.unmount()

    // The next prompt answers what was asked
    await $.prompt.submit({ text: 'コミットして', ...TYPED })
    const after = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await after.find({ type: 'Text', text: /^あなたの返答待ち$/ })).toBeUndefined()
    await after.unmount()
  })

  test('a mod loaded mid-session starts from the transcript, and opens where nothing draws yet', async ($, on) => {
    const clock = mock.clock(on)
    const opened: string[] = []
    const asked: string[] = []
    on('command.register', () => ({ value: { command: 'session-summary' } }))
    on('ui.open', (_, e) => {
      opened.push(e.id)
      return { value: { isPlaced: false, reason: 'no surface attached' } } as const
    })
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('process.run', () => ({
      value: { exitCode: 1, stdout: '', stderr: 'offline', isStdoutTruncated: false, isStderrTruncated: false },
    }))
    on('model.complete', (_, e) => {
      asked.push(e.prompt)
      return {
        value: {
          isAnswered: true,
          text: '{"goal": "サマリのペインを作る", "progress": ["実装中"]}',
          usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
      }
    })
    on('session.messages', () => ({
      value: [
        { role: 'user', text: '<system-reminder>rules</system-reminder>\nサマリのペインがほしい', toolUses: [] },
        {
          role: 'assistant',
          text: '',
          toolUses: [
            {
              tool_use_id: 'a',
              tool: 'mcp__ccd_turn__update_plan',
              input: { items: [{ content: '実装する', status: 'in_progress' }] },
              text: 'ok',
            },
            { tool_use_id: 'b', tool: 'Bash', input: { command: 'gh pr create --fill' }, text: PR_URL },
            { tool_use_id: 'c', tool: 'Bash', input: { command: 'gh pr create' }, text: 'https://github.com/o/r/pull/9', isError: true },
            {
              tool_use_id: 'd',
              tool: 'AskUserQuestion',
              input: { questions: [{ question: 'どちらにしますか？', header: '方式' }] },
              result: { answers: { 'どちらにしますか？': 'Aにする' } },
              text: 'ok',
            },
            { tool_use_id: 'w0', tool: 'mcp__ccd_turn__wrap_up', input: { recap: 'r', ask: '前のターンの質問' }, text: 'ok' },
          ],
        },
        { role: 'user', text: 'Base directory for this skill: /tmp/skill', toolUses: [] },
        { role: 'user', text: '<task-notification>mods reloaded</task-notification>', toolUses: [] },
        { role: 'user', text: 'PRが出ないので直してほしい', toolUses: [] },
        {
          role: 'assistant',
          text: '実装を進めています。',
          toolUses: [
            { tool_use_id: 'e', tool: 'Bash', input: { command: 'ls' }, text: 'ok' },
            { tool_use_id: 'w1', tool: 'mcp__ccd_turn__wrap_up', input: { recap: 'r', ask: '続けますか？' }, text: 'ok' },
          ],
        },
      ],
    }))

    await $.session.start({ cwd: '/', surface: null, isInteractive: false })
    await clock.settle()

    expect(opened).toEqual(['session-summary'])
    expect(asked.length).toBe(1)
    expect(beforeIt(asked[0])).toMatch(/1\. サマリのペインがほしい/)
    expect(thisTurn(asked[0])).toMatch(/PRが出ないので直してほしい/)
    expect(asked[0]).not.toMatch(/Base directory|system-reminder|task-notification/)

    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect((await ui.find({ type: 'Text', text: /サマリのペインを作る/ }))?.text).toBe('サマリのペインを作る')
    expect(asked[0]).toMatch(/\[x\] 実装する/)
    expect(await ui.find({ type: 'Text', text: /chroju\/dotfiles#33/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /o\/r#9/ })).toBeUndefined()
    // What was picked and what is asked now are read from the transcript too
    expect(await ui.find({ type: 'Text', text: /^方式$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^続けますか？$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /前のターンの質問/ })).toBeUndefined()
    // A line is a button once its turn has a row: the turn's first tool call
    const lines = await ui.findAll({ type: 'Button' })
    expect(lines.map(line => line.key)).toEqual(['jump-0', 'decided-0'])
    await ui.press({ key: 'jump-0' })
    await ui.press({ key: 'decided-0' })
    await ui.unmount()

    // A conversation that does not move says why: the kit has nothing that scrolls one
    const again = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await again.find({ type: 'Text', text: /会話を動かせませんでした \(.*ui\.scroll/ })).toBeDefined()
    await again.unmount()
  })

  test('the terminal opens the pane only when asked', async ($, on) => {
    const clock = mock.clock(on)
    const opened: string[] = []
    on('command.register', () => ({ value: { command: 'session-summary' } }))
    on('ui.open', (_, e) => {
      opened.push(e.id)
      return { value: { isPlaced: true } } as const
    })
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.messages', () => ({ value: [] }))

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await clock.settle()
    expect(opened).toEqual([])
  })

  test('a prompt typed while a turn runs is read with the turn after it', async ($, on) => {
    const clock = mock.clock(on)
    const asked: string[] = []
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('model.complete', (_, e) => {
      asked.push(e.prompt)
      return { value: { isAnswered: true, text: '{"goal": "g", "progress": ["p"]}', usage: USAGE } }
    })
    const turn = (turnId: string, answer: string) =>
      $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId, reason: 'answer' })

    await $.prompt.submit({ text: '1件目の依頼', ...TYPED })
    await $.prompt.submit({ text: '途中で足した依頼', ...TYPED, turnId: 't1' })
    await turn('t1', '最初の回答')
    await clock.settle()
    await turn('t2', '次の回答')
    await clock.settle()

    expect(asked.length).toBe(2)
    expect(thisTurn(asked[0])).toMatch(/1件目の依頼/)
    expect(asked[0]).not.toMatch(/途中で足した依頼/)
    expect(beforeIt(asked[0])).toMatch(/\(なし\)/)
    expect(thisTurn(asked[1])).toMatch(/途中で足した依頼/)
    expect(thisTurn(asked[1])).not.toMatch(/1件目の依頼/)
    // Read with the first turn, it is what came before the second
    expect(beforeIt(asked[1])).toMatch(/1\. 1件目の依頼/)
    expect(beforeIt(asked[1])).not.toMatch(/途中で足した依頼/)
  })

  test("a subagent's plan and turns leave the summary alone", async ($, on) => {
    const clock = mock.clock(on)
    let asked = 0
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('tool.call', () => ({ result: {}, text: 'ok' }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    const prompts: string[] = []
    on('model.complete', (_, e) => {
      asked += 1
      prompts.push(e.prompt)
      return { value: { isAnswered: true, text: '{"goal": "g", "progress": ["p"]}', usage: USAGE } }
    })

    await $.prompt.submit({ text: '本体の依頼', ...TYPED })
    await $.tool.call({ tool: 'mcp__ccd_turn__update_plan', items: [{ content: '本体の作業', status: 'in_progress' }] } as never)
    await $.tool.call({
      tool: 'mcp__ccd_turn__update_plan',
      agentId: 'a1',
      items: [{ content: 'サブエージェントの作業', status: 'in_progress' }],
    } as never)
    await $.tool.call({ tool: 'mcp__ccd_turn__wrap_up', agentId: 'a1', recap: 'done', ask: 'サブエージェントの質問' } as never)
    await $.turn.complete({ answer: '報告', durationMs: 5, isAborted: false, turnId: 's1', agentId: 'a1', reason: 'answer' })
    await clock.settle()

    expect(asked).toBe(0)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    // Neither its question nor its turn shows; its plan stays out of the summarizer
    expect(await ui.find({ type: 'Text', text: /サブエージェントの質問/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /^0$/ }))?.text).toBe('0')
    await ui.unmount()

    await $.turn.complete({ answer: '本体の回答', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' })
    await clock.settle()
    expect(asked).toBe(1)
    expect(prompts[0]).toMatch(/\[>\] 本体の作業/)
    expect(prompts[0]).not.toMatch(/サブエージェントの作業/)
  })

  test('where nothing draws, no model is asked and no timer polls', async ($, on) => {
    const clock = mock.clock(on)
    let asked = 0
    let ran = 0
    on('session.surfaces', () => ({ value: [] }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('classic.PostToolUse', () => ({}))
    on('model.complete', () => {
      asked += 1
      return { value: { isAnswered: true, text: '{}', usage: USAGE } }
    })
    on('process.run', () => {
      ran += 1
      const stdout = JSON.stringify({ title: 'still open', state: 'OPEN', statusCheckRollup: [{ status: 'IN_PROGRESS' }] })
      return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    })

    await $.prompt.submit({ text: 'PRを作って', ...TYPED })
    await bash($, 'gh pr create --fill', PR_URL)
    await $.turn.complete({ answer: '作りました。', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' })
    await clock.settle()

    // the PR is read where it was found and at the turn's end, and is listed
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await ui.find({ type: 'Text', text: /still open/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /要約に失敗 \(no-surface\)/ })).toBeDefined()
    await ui.unmount()

    const before = ran
    await clock.advance(10 * 60_000)
    expect(ran).toBe(before)
    expect(asked).toBe(0)
  })

  // The kit raises no `ui.close`, so the person's own close is not covered here
  test('a reload opens the pane again, and so does the command', async ($, on) => {
    const clock = mock.clock(on)
    let opened = 0
    on('command.register', () => ({ value: { command: 'session-summary' } }))
    on('ui.open', () => {
      opened += 1
      return { value: { isPlaced: true } } as const
    })
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('session.messages', () => ({ value: [] }))
    on('command.run', () => ({ text: '' }))
    const start = () => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

    await start()
    await start()
    await clock.settle()
    expect(opened).toBe(2)
    await $.command.run({
      command: 'session-summary',
      args: '',
      origin: { kind: 'composer' },
      presentation: { isFullscreen: true, columns: 160 },
    })
    expect(opened).toBe(3)
  })

  test('a skill run with nothing typed gives the goal, a command with no turn does not', async ($, on) => {
    const clock = mock.clock(on)
    const asked: string[] = []
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.start', (_, e) => ({ turnId: e.turnId }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('model.complete', (_, e) => {
      asked.push(e.prompt)
      return { value: { isAnswered: true, text: '{"goal": "変更をコミットしてpushする", "progress": ["コミット済み"]}', usage: USAGE } }
    })
    const goal = async () => {
      const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
      const found = await ui.find({ type: 'Text', text: /^\/|プロンプトを送ると|コミットして/ })
      await ui.unmount()
      return found?.text
    }

    // answered by the app itself: no turn starts
    await $.prompt.submit({ text: '/model fable', command: { name: 'model', args: 'fable' }, ...TYPED })
    expect(await goal()).toMatch(/プロンプトを送ると/)

    await $.prompt.submit({ text: '/commit', command: { name: 'commit', args: 'main' }, ...TYPED })
    await $.turn.start({ text: '', turnId: 't1' })
    expect(await goal()).toBe('/commit main')

    await $.turn.complete({ answer: 'コミットしてpushしました。', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' })
    await clock.settle()
    expect(asked.length).toBe(1)
    expect(asked[0]).toMatch(/\/commit main/)
    expect(asked[0]).not.toMatch(/\/model/)
    expect(await goal()).toBe('変更をコミットしてpushする')
  })

  test('several PRs each get a card, and only the live ones are asked about again', async ($, on) => {
    const clock = mock.clock(on)
    const fetched: string[] = []
    let isCiDone = false
    const pr = (n: number) => `https://github.com/chroju/dotfiles/pull/${n}`
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('classic.PostToolUse', () => ({}))
    on('model.complete', () => ({ value: { isAnswered: true, text: '{"goal": "g", "progress": ["p"]}', usage: USAGE } }))
    on('process.run', (_, e) => {
      const other = beside(e.argv)
      if (other !== undefined) return other
      const url = e.argv[3] ?? ''
      fetched.push(url)
      const json =
        url === pr(34)
          ? { title: 'second: merged', state: 'MERGED', isDraft: false, reviewDecision: '', statusCheckRollup: [], additions: 1, deletions: 1 }
          : url === pr(35)
            ? { title: 'third: draft', state: 'OPEN', isDraft: true, reviewDecision: 'REVIEW_REQUIRED', statusCheckRollup: [{ context: 'ci/lint', state: 'FAILURE' }], additions: 9, deletions: 0 }
            : {
                title: 'first: open',
                state: 'OPEN',
                isDraft: false,
                reviewDecision: 'CHANGES_REQUESTED',
                statusCheckRollup: [{ status: isCiDone ? 'COMPLETED' : 'IN_PROGRESS', conclusion: isCiDone ? 'SUCCESS' : '' }],
                additions: 3,
                deletions: 2,
              }
      return { value: { exitCode: 0, stdout: JSON.stringify(json), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    })
    const create = (out: string) => bash($, 'gh pr create --fill', out)

    await create(pr(33))
    await create(`a pull request already exists:\n${pr(33)}`)
    await create(pr(34))
    await create(pr(35))
    await clock.settle()

    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, surface })
      for (const text of [/first: open/, /second: merged/, /third: draft/, /dotfiles#33/, /dotfiles#34/, /dotfiles#35/]) {
        expect(await ui.find({ type: 'Text', text })).toBeDefined()
      }
      expect(await ui.find({ type: 'Text', text: /^3件$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /PR \(2 open\)/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /CI 実行中 0\/1/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /CI 1件失敗/ })).toBeDefined()
      expect((await ui.find({ type: 'Text', text: /ci\/lint/ }))?.text).toBe('✕ ci/lint')
      // The merged one is past needing a hand
      expect((await ui.findAll({ type: 'Text', text: /未解決のレビューコメント 1件/ })).length).toBe(2)
      expect(await ui.find({ type: 'Text', text: /修正依頼あり/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /レビュー待ち/ })).toBeDefined()
      await ui.unmount()
    }

    // a minute on: the one with a check running is asked about, the merged one never again
    fetched.length = 0
    isCiDone = true
    await clock.advance(60_000)
    expect(fetched).toEqual([pr(33)])
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await ui.find({ type: 'Text', text: /CI 通過 1\/1/ })).toBeDefined()
    await ui.unmount()

    // four more minutes: the quiet draft is asked about too
    fetched.length = 0
    await clock.advance(4 * 60_000)
    expect(fetched.includes(pr(35))).toBe(true)
    expect(fetched.includes(pr(34))).toBe(false)
  })

  test('a PR the app tied to the session is taken once gh says it was opened in it', async ($, on) => {
    const clock = mock.clock(on, { now: Date.UTC(2026, 11, 2, 9, 0) })
    const viewed: string[] = []
    let isGhUp = false
    const pr = (n: number) => `https://github.com/globis-org/globis-security/pull/${n}`
    const out = (stdout: string, exitCode = 0) => ({
      value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    })
    on('command.register', () => ({ value: { command: 'session-summary' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }) as const)
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('session.messages', () => ({ value: [] }))
    on('session.info', () => ({ value: { transcriptPath: '/sessions/s1.jsonl' } }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('model.complete', () => ({ value: { isAnswered: true, text: '{"goal": "g", "progress": ["p"]}', usage: USAGE } }))
    on('process.run', (_, e) => {
      const other = beside(e.argv)
      if (other !== undefined) return other
      if (e.argv[0] === 'grep') return out('"timestamp":"2026-12-01T09:00:00.000Z"\n')
      if (e.argv[0] === 'sh') {
        expect(e.argv.at(-1)).toBe('/sessions/s1.jsonl')
        return out([22, 22, 23, 25].map(n => `"prUrl":"${pr(n)}"`).join('\n'))
      }
      const url = e.argv[3] ?? ''
      viewed.push(url)
      // opened in the session, opened days before it, and one gh cannot read yet
      if (url === pr(22)) return out(JSON.stringify({ title: 'cut off by tail', state: 'OPEN', createdAt: '2026-12-01T10:00:00Z' }))
      if (url === pr(23)) return out(JSON.stringify({ title: 'only looked at', state: 'OPEN', createdAt: '2026-11-27T03:07:00Z' }))
      return isGhUp ? out(JSON.stringify({ title: 'read later', state: 'MERGED', createdAt: '2026-12-02T01:00:00Z' })) : out('', 1)
    })
    const shown = async () => {
      const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
      const found = await Promise.all([22, 23, 25].map(n => ui.find({ type: 'Text', text: new RegExp(`globis-security#${n}$`) })))
      await ui.unmount()
      return found.map(one => one !== undefined)
    }

    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await clock.settle()
    expect(await shown()).toEqual([true, false, false])
    expect(viewed.sort()).toEqual([pr(22), pr(23), pr(25)])

    // the next turn asks again only about the one gh could not read
    viewed.length = 0
    isGhUp = true
    await $.turn.complete({ answer: '続きです。', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' })
    await clock.settle()
    expect(await shown()).toEqual([true, false, true])
    expect(viewed.includes(pr(23))).toBe(false)
    expect(viewed.includes(pr(25))).toBe(true)
  })

  test('before any prompt the pane says what will appear', async ($, on) => {
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, surface })
      expect(await ui.find({ type: 'Text', text: /プロンプトを送ると/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /PR はまだありません/ })).toBeDefined()
      await ui.unmount()
    }
  })

  test('a summarizer that fails keeps the first prompt as the goal', async ($, on) => {
    const clock = mock.clock(on)
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('model.complete', () => ({
      value: {
        isAnswered: false,
        reason: 'api-error',
        status: 529,
        error: 'overloaded',
        usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    }))

    await $.prompt.submit({ text: 'テストを直して', ...TYPED })
    await $.turn.complete({ answer: '直しました。', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' })
    await clock.settle()

    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect((await ui.find({ type: 'Text', text: /テストを直して/ }))?.text).toBe('テストを直して')
    expect(await ui.find({ type: 'Text', text: /最初のプロンプト/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /更新中/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /要約に失敗 \(api-error\)/ })).toBeDefined()
    await ui.unmount()
  })

  test('the goal keeps its wording while the aim stays, and is rewritten once it moves', async ($, on) => {
    const clock = mock.clock(on)
    const replies = [
      '{"reading": "r", "goal": "ペインで状況が分かるようにする", "progress": ["作った"]}',
      '{"reading": "r", "change": "なし", "goal": "ペインで状況を把握できるようにする", "progress": ["直した"]}',
      '{"reading": "r", "change": "広がった", "goal": "全セッションの状況が分かるようにする", "progress": ["広げた"]}',
    ]
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('model.complete', () => ({ value: { isAnswered: true, text: replies.shift() ?? '{}', usage: USAGE } }))
    const turn = async (turnId: string, text: string) => {
      await $.prompt.submit({ text, ...TYPED })
      await $.turn.complete({ answer: '回答', durationMs: 5, isAborted: false, turnId, reason: 'answer' })
      await clock.settle()
    }
    const goal = async (pattern: RegExp) => {
      const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
      const found = await ui.find({ type: 'Text', text: pattern })
      await ui.unmount()
      return found?.text
    }

    await turn('t1', 'ペインがほしい')
    expect(await goal(/状況が分かる/)).toBe('ペインで状況が分かるようにする')
    await turn('t2', '色を直して')
    expect(await goal(/ペインで状況/)).toBe('ペインで状況が分かるようにする')
    await turn('t3', '他のセッションも見たい')
    expect(await goal(/全セッション/)).toBe('全セッションの状況が分かるようにする')
  })

  test('an issue the person names, or one the session opens, is listed with its link', async ($, on) => {
    const clock = mock.clock(on)
    const viewed: string[] = []
    const issue = (n: number) => `https://github.com/chroju/dotfiles/issues/${n}`
    on('command.register', () => ({ value: { command: 'session-summary' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.cwd', () => ({ value: '/work/dotfiles' }))
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('session.messages', () => ({ value: [] }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('classic.PostToolUse', () => ({}))
    on('model.complete', () => ({ value: { isAnswered: true, text: '{"goal": "g", "progress": ["p"]}', usage: USAGE } }))
    on('process.run', (_, e) => {
      const other = beside(e.argv)
      if (other !== undefined) return other
      if (e.argv[1] !== 'issue') return ran('', 1)
      const url = e.argv[3] ?? ''
      viewed.push(url)
      // #33 is a pull request: gh answers with where it really lives
      if (url === issue(33)) return ran(JSON.stringify({ title: 'a PR', state: 'OPEN', url: 'https://github.com/chroju/dotfiles/pull/33' }))
      if (url === issue(12)) return ran(JSON.stringify({ title: 'ペインの余白を直す', state: 'OPEN', url }))
      return ran(JSON.stringify({ title: 'あとでやること', state: 'CLOSED', url }))
    })

    await $.session.start({ cwd: '/work/dotfiles', surface: 'desktop', isInteractive: true })
    await clock.settle()
    await $.prompt.submit({ text: `${issue(12)} をお願い。#33 のレビューも見て`, ...TYPED })
    await bash($, 'gh issue create -t "あとでやること"', `${issue(14)}\n`)
    await clock.settle()

    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, surface })
      expect((await ui.find({ type: 'Text', text: /余白/ }))?.text).toBe('ペインの余白を直す')
      expect(await ui.find({ type: 'Text', text: /^chroju\/dotfiles#12$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^あとでやること$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^chroju\/dotfiles#14 ・ closed$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^a PR$/ })).toBeUndefined()
      expect(await ui.find({ type: 'Text', text: /^2件$/ })).toBeDefined()
      await ui.unmount()
    }

    // At a turn's end only the one still open is asked about again
    viewed.length = 0
    await $.turn.complete({ answer: '直しました。', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' })
    await clock.settle()
    expect(viewed).toEqual([issue(12)])
  })

  test('a /clear while a summary is written leaves nothing of the conversation before it', async ($, on) => {
    const clock = mock.clock(on)
    const asked: string[] = []
    const held: (() => void)[] = []
    on('command.register', () => ({ value: { command: 'session-summary' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.end', (_, e) => ({ sessionId: e.sessionId }))
    on('session.cwd', () => ({ value: '/work/dotfiles' }))
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('session.messages', () => ({ value: [] }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    const viewed: string[] = []
    on('process.run', (_, e) => {
      if (e.argv[1] === 'issue') viewed.push(e.argv[3] ?? '')
      return beside(e.argv) ?? ran('', 1)
    })
    on('model.complete', async (_, e) => {
      asked.push(e.prompt)
      const n = asked.length
      // The first reply waits until the test lets it go
      if (n === 1) await new Promise<void>(release => held.push(release))
      return { value: { isAnswered: true, text: `{"goal": "目的${n}", "progress": ["経過${n}"]}`, usage: USAGE } }
    })
    const turn = (turnId: string, answer: string) =>
      $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId, reason: 'answer' })

    await $.session.start({ cwd: '/work/dotfiles', surface: 'desktop', isInteractive: true })
    await clock.settle()
    await $.prompt.submit({ text: '前の会話の依頼', ...TYPED })
    await turn('t1', '前の会話の回答')
    await clock.settle()
    expect(asked.length).toBe(1)

    await $.session.end({ reason: 'clear', sessionId: 's1', resume: {} } as never)
    await $.prompt.submit({ text: '新しい会話の依頼 #12', ...TYPED })
    await clock.settle()
    // The repository is the process's, not the conversation's: a bare `#12`
    // is read against it before any turn ends
    expect(viewed).toEqual(['https://github.com/chroju/dotfiles/issues/12'])
    await turn('t2', '新しい会話の回答')
    held.shift()?.()
    await clock.settle()

    // The new conversation's turn is summarized, never dropped with the old one
    expect(asked.length).toBe(2)
    expect(thisTurn(asked[1])).toMatch(/新しい会話の依頼/)
    expect(asked[1]).not.toMatch(/前の会話/)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await ui.find({ type: 'Text', text: /目的1|経過1|前の会話/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^目的2$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^経過2$/ })).toBeDefined()
    await ui.unmount()
  })

  test('a guess gh could not read is kept for a few turns, one gh does not find is dropped', async ($, on) => {
    const clock = mock.clock(on)
    const issue = (n: number) => `https://github.com/chroju/dotfiles/issues/${n}`
    let isOnline = false
    let viewed: string[] = []
    const failed = (stderr: string) => ({
      value: { exitCode: 1, stdout: '', stderr, isStdoutTruncated: false, isStderrTruncated: false },
    })
    on('command.register', () => ({ value: { command: 'session-summary' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.cwd', () => ({ value: '/work/dotfiles' }))
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('session.messages', () => ({ value: [] }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('model.complete', () => ({ value: { isAnswered: true, text: '{"goal": "g", "progress": ["p"]}', usage: USAGE } }))
    on('process.run', (_, e) => {
      const other = beside(e.argv)
      if (other !== undefined) return other
      if (e.argv[1] !== 'issue') return ran('', 1)
      const url = e.argv[3] ?? ''
      viewed.push(url)
      if (url === issue(99)) return failed('GraphQL: Could not resolve to an issue or pull request with the number of 99. (repository.issue)')
      if (url === issue(13) || !isOnline) return failed('error connecting to api.github.com')
      return ran(JSON.stringify({ title: '余白を直す', state: 'OPEN', url }))
    })
    const turn = async (n: number) => {
      viewed = []
      await $.turn.complete({ answer: '進めました。', durationMs: 5, isAborted: false, turnId: `t${n}`, reason: 'answer' })
      await clock.settle()
    }

    await $.session.start({ cwd: '/work/dotfiles', surface: 'desktop', isInteractive: true })
    await clock.settle()
    await $.prompt.submit({ text: '#12 と #13 と #99 を見て', ...TYPED })
    await clock.settle()
    // gh was offline for #12 and #13: both are asked about again. #99 is not there
    await turn(1)
    expect(viewed.sort()).toEqual([issue(12), issue(13)])
    isOnline = true
    await turn(2)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await ui.find({ type: 'Text', text: /^余白を直す$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^chroju\/dotfiles#12$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /#13|#99/ })).toBeUndefined()
    await ui.unmount()
    // #13 never answers: it is asked about for three turns, the read at the
    // prompt not counted, then no more
    await turn(3)
    expect(viewed.sort()).toEqual([issue(12), issue(13)])
    await turn(4)
    expect(viewed).toEqual([issue(12)])
  })

  test('a prompt sent while the transcript is read is kept, and the turns before are counted', async ($, on) => {
    const clock = mock.clock(on)
    const asked: string[] = []
    const held: (() => void)[] = []
    on('command.register', () => ({ value: { command: 'session-summary' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('process.run', () => ran('', 1))
    on('model.complete', (_, e) => {
      asked.push(e.prompt)
      return { value: { isAnswered: true, text: '{"goal": "ペインを作る", "progress": ["作った"]}', usage: USAGE } }
    })
    let reads = 0
    on('session.messages', async () => {
      reads += 1
      // The first read, the whole transcript, waits until the test lets it go
      if (reads === 1) await new Promise<void>(release => held.push(release))
      return {
        value: [
          { role: 'user', text: 'ペインがほしい', uuid: 'u1', toolUses: [] },
          { role: 'assistant', text: '作りました。', uuid: 'a1', toolUses: [{ tool_use_id: 'x', tool: 'Bash', input: { command: 'ls' }, text: 'ok' }] },
          { role: 'user', text: '色を直して', uuid: 'u2', toolUses: [] },
          { role: 'assistant', text: '直しました。', uuid: 'a2', toolUses: [] },
        ],
      } as never
    })

    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.prompt.submit({ text: '次は余白を見て', ...TYPED })
    held.shift()?.()
    await clock.settle()

    // The first prompt of the conversation is the entry, not the one just sent
    expect(asked.length).toBe(1)
    expect(beforeIt(asked[0])).toMatch(/1\. ペインがほしい/)
    expect(asked[0]).toMatch(/今回のターンは 2/)
    await $.turn.complete({ answer: '余白を直しました。', durationMs: 5, isAborted: false, turnId: 't3', reason: 'answer' })
    await clock.settle()
    expect(asked.length).toBe(2)
    expect(thisTurn(asked[1])).toMatch(/次は余白を見て/)
    expect(asked[1]).toMatch(/今回のターンは 3/)
    const widget = await $.ui.mount({ ...PANE, props: { ...PANE.props, placement: 'widget' }, surface: 'desktop' })
    expect((await widget.find({ type: 'Text', text: /ターン/ }))?.text).toMatch(/3ターン/)
    await widget.unmount()
  })

  test('a summary skipped where nothing drew is written once a surface attaches', async ($, on) => {
    const clock = mock.clock(on)
    let surfaces: 'desktop'[] = []
    let asked = 0
    on('session.surfaces', () => ({ value: surfaces }))
    on('session.attach', (_, e) => ({ clientId: e.clientId }) as never)
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('process.run', () => ran('', 1))
    on('model.complete', () => {
      asked += 1
      return { value: { isAnswered: true, text: '{"goal": "ペインを作る", "progress": ["作った"]}', usage: USAGE } }
    })

    await $.prompt.submit({ text: 'ペインがほしい', ...TYPED })
    await $.turn.complete({ answer: '作りました。', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' })
    await clock.settle()
    expect(asked).toBe(0)

    surfaces = ['desktop']
    await $.session.attach({ surface: 'desktop', clientId: 'c1' })
    await clock.settle()
    expect(asked).toBe(1)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await ui.find({ type: 'Text', text: /^ペインを作る$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /要約に失敗/ })).toBeUndefined()
    await ui.unmount()
  })

  test("a subagent's question is a decision with no row, and a button's follow-up answers what was asked", async ($, on) => {
    const clock = mock.clock(on)
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('tool.call', (_, e) =>
      e.tool === 'AskUserQuestion'
        ? ({ result: { answers: { '色は？': '橙' } }, text: 'ok' } as never)
        : { result: {}, text: 'ok' },
    )
    on('process.run', () => ran('', 1))

    await $.prompt.submit({ text: 'ペインがほしい', ...TYPED })
    await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: '色は？', header: '色' }], agentId: 'sub1', tool_use_id: 'q1' } as never)
    await $.tool.call({ tool: 'mcp__ccd_turn__wrap_up', recap: 'r', ask: 'コミットしますか？', actions: [{ label: 'コミットして' }] } as never)
    await clock.settle()

    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await ui.find({ type: 'Text', text: /^色$/ })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'decided-0' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^コミットしますか？$/ })).toBeDefined()
    await ui.unmount()

    await $.prompt.submit({ text: 'コミットして', wait: false, origin: { kind: 'auto-continuation' } } as never)
    const after = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await after.find({ type: 'Text', text: /^コミットしますか？$/ })).toBeUndefined()
    await after.unmount()
  })

  test('a PR is found at the turn end where PostToolUse was sent past the mod', async ($, on) => {
    const clock = mock.clock(on)
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('model.complete', () => ({ value: { isAnswered: true, text: '{"goal": "g", "progress": ["p"]}', usage: USAGE } }))
    on('process.run', (_, e) => {
      const other = beside(e.argv)
      if (other !== undefined) return other
      if (e.argv[1] !== 'pr') return ran('', 1)
      return ran(
        JSON.stringify({ title: 'feat: pane', state: 'OPEN', isDraft: false, reviewDecision: '', statusCheckRollup: [], additions: 1, deletions: 0 }),
      )
    })
    on('session.messages', () => ({
      value: [
        { role: 'user', text: 'PRを作って', uuid: 'u1', toolUses: [] },
        {
          role: 'assistant',
          text: '作りました。',
          uuid: 'a1',
          toolUses: [
            {
              tool_use_id: 'b1',
              tool: 'Bash',
              input: { command: 'gh pr create --fill' },
              result: { stdout: `${PR_URL}\n`, stderr: '', interrupted: false },
              text: `${PR_URL}\n`,
            },
          ],
        },
      ],
    }) as never)

    await $.prompt.submit({ text: 'PRを作って', ...TYPED })
    await $.turn.complete({ answer: '作りました。', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' })
    await clock.settle()

    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await ui.find({ type: 'Text', text: /feat: pane/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /dotfiles#33/ })).toBeDefined()
    await ui.unmount()
  })

  test('a turn nobody typed for is read from where the turn before ended', async ($, on) => {
    const clock = mock.clock(on)
    const reads: unknown[] = []
    const first = [
      { role: 'user', text: 'ペインがほしい', uuid: 'u1', toolUses: [] },
      { role: 'assistant', text: '作りました。', uuid: 'a1', toolUses: [{ tool_use_id: 'old', tool: 'Bash', input: {}, text: 'ok' }] },
    ]
    const second = [
      { role: 'user', text: '<task-notification>done</task-notification>', uuid: 'n1', toolUses: [] },
      { role: 'assistant', text: '確認しました。', uuid: 'a2', toolUses: [{ tool_use_id: 'new', tool: 'Bash', input: {}, text: 'ok' }] },
    ]
    let rows = first
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('process.run', () => ran('', 1))
    on('model.complete', () => ({ value: { isAnswered: true, text: '{"goal": "g", "progress": ["p"]}', usage: USAGE } }))
    on('session.messages', (_, e) => {
      reads.push({ ...e })
      return { value: (e as { after?: string }).after === 'a1' ? second : rows } as never
    })
    const turn = (turnId: string, answer: string) =>
      $.turn.complete({ answer, durationMs: 5, isAborted: false, turnId, reason: 'answer' })

    await $.prompt.submit({ text: 'ペインがほしい', ...TYPED })
    await turn('t1', '作りました。')
    await clock.settle()
    expect(reads).toEqual([{ last: 200 }])

    rows = [...first, ...second]
    await turn('t2', '確認しました。')
    await clock.settle()
    // Only what followed the first turn: its rows are the second turn's alone
    expect(reads).toEqual([{ last: 200 }, { after: 'a1' }])
  })

  test('the prompt of a turn still running is left to that turn, and read once', async ($, on) => {
    const clock = mock.clock(on)
    const asked: string[] = []
    const held: (() => void)[] = []
    on('command.register', () => ({ value: { command: 'session-summary' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('process.run', () => ran('', 1))
    on('model.complete', (_, e) => {
      asked.push(e.prompt)
      return { value: { isAnswered: true, text: '{"goal": "ペインを作る", "progress": ["作った"]}', usage: USAGE } }
    })
    let reads = 0
    on('session.messages', async () => {
      reads += 1
      if (reads === 1) await new Promise<void>(release => held.push(release))
      return {
        value: [
          { role: 'user', text: 'ペインがほしい', uuid: 'u1', toolUses: [] },
          {
            role: 'assistant',
            text: '作りました。',
            uuid: 'a1',
            toolUses: [
              { tool_use_id: 'q', tool: 'AskUserQuestion', input: { questions: [{ question: '色は？', header: '色' }] }, result: { answers: { '色は？': '橙' } }, text: 'ok' },
            ],
          },
          { role: 'user', text: '色を直して', uuid: 'u2', toolUses: [] },
          { role: 'assistant', text: '途中経過です。', uuid: 'a2', toolUses: [{ tool_use_id: 'x', tool: 'Bash', input: { command: 'ls' } }] },
        ],
      } as never
    })
    const count = (text: string | undefined, word: string) => (text ?? '').split(word).length - 1

    // The mod is loaded while the second turn runs, and its prompt arrives meanwhile
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.prompt.submit({ text: '色を直して', ...TYPED })
    held.shift()?.()
    await clock.settle()

    // Only the turn that is over is summarized, with its own answer
    expect(asked.length).toBe(1)
    expect(thisTurn(asked[0])).toMatch(/ペインがほしい/)
    expect(asked[0]).not.toMatch(/色を直して|途中経過/)
    expect(asked[0]).toMatch(/今回のターンは 1/)

    // A second start (a reload) reads nothing twice
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await clock.settle()
    expect(asked.length).toBe(1)

    await $.turn.complete({ answer: '直しました。', durationMs: 5, isAborted: false, turnId: 't2', reason: 'answer' })
    await clock.settle()
    expect(asked.length).toBe(2)
    expect(count(thisTurn(asked[1]), '色を直して')).toBe(1)
    expect(asked[1]).toMatch(/今回のターンは 2/)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect((await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('decided-')).length).toBe(1)
    await ui.unmount()
  })

  test('a conversation that ended on an interruption counts its last turn', async ($, on) => {
    const clock = mock.clock(on)
    on('command.register', () => ({ value: { command: 'session-summary' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('process.run', () => ran('', 1))
    on('model.complete', () => ({ value: { isAnswered: true, text: '{"goal": "g", "progress": ["p"]}', usage: USAGE } }))
    on('session.messages', () => {
      return {
        value: [
          { role: 'user', text: 'ペインがほしい', uuid: 'u1', toolUses: [] },
          { role: 'assistant', text: '作りました。', uuid: 'a1', toolUses: [] },
          { role: 'user', text: '色を直して', uuid: 'u2', toolUses: [] },
          { role: 'assistant', text: '', uuid: 'a2', toolUses: [{ tool_use_id: 'x', tool: 'Bash', input: { command: 'ls' } }] },
          { role: 'user', text: '[Request interrupted by user for tool use]', uuid: 'i1', toolUses: [] },
        ],
      } as never
    })
    const turns = async () => {
      const widget = await $.ui.mount({ ...PANE, props: { ...PANE.props, placement: 'widget' }, surface: 'desktop' })
      const text = (await widget.find({ type: 'Text', text: /ターン/ }))?.text
      await widget.unmount()
      return text
    }

    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await clock.settle()
    expect(await turns()).toMatch(/2ターン/)
  })

  test('a transcript read that ends after a turn did leaves that turn as it is', async ($, on) => {
    const clock = mock.clock(on)
    const held: (() => void)[] = []
    on('command.register', () => ({ value: { command: 'session-summary' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
    on('process.run', () => ran('', 1))
    on('model.complete', () => ({ value: { isAnswered: true, text: '{"goal": "いまの目的", "progress": ["p"]}', usage: USAGE } }))
    let reads = 0
    on('session.messages', async () => {
      reads += 1
      if (reads === 1) await new Promise<void>(release => held.push(release))
      return {
        value: [
          { role: 'user', text: '昔の依頼', uuid: 'u1', toolUses: [] },
          { role: 'assistant', text: '昔の回答。', uuid: 'a1', toolUses: [] },
          { role: 'user', text: 'その次の依頼', uuid: 'u2', toolUses: [] },
          { role: 'assistant', text: 'その次の回答。', uuid: 'a2', toolUses: [] },
        ],
      } as never
    })

    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await $.prompt.submit({ text: 'いまの依頼', ...TYPED })
    await $.turn.complete({ answer: 'いまの回答。', durationMs: 5, isAborted: false, turnId: 't1', reason: 'answer' })
    await clock.settle()
    held.shift()?.()
    await clock.settle()

    const widget = await $.ui.mount({ ...PANE, props: { ...PANE.props, placement: 'widget' }, surface: 'desktop' })
    expect((await widget.find({ type: 'Text', text: /ターン/ }))?.text).toMatch(/1ターン/)
    await widget.unmount()
  })

  test('a mod loaded twice in the first turn lists what was decided once', async ($, on) => {
    const clock = mock.clock(on)
    on('command.register', () => ({ value: { command: 'session-summary' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('process.run', () => ran('', 1))
    on('session.messages', () => ({
      value: [
        { role: 'user', text: 'ペインがほしい', uuid: 'u1', toolUses: [] },
        {
          role: 'assistant',
          text: '',
          uuid: 'a1',
          toolUses: [
            { tool_use_id: 'q', tool: 'AskUserQuestion', input: { questions: [{ question: '色は？', header: '色' }] }, result: { answers: { '色は？': '橙' } }, text: 'ok' },
            { tool_use_id: 'x', tool: 'Bash', input: { command: 'ls' } },
          ],
        },
      ],
    }) as never)

    // Nothing is over yet, so the second start reads the same transcript again
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await clock.settle()
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await clock.settle()

    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect((await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('decided-')).length).toBe(1)
    await ui.unmount()
  })

  test('a row the app wrote after the last answer does not make its turn a running one', async ($, on) => {
    const clock = mock.clock(on)
    const asked: string[] = []
    on('command.register', () => ({ value: { command: 'session-summary' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('process.run', () => ran('', 1))
    on('model.complete', (_, e) => {
      asked.push(e.prompt)
      return { value: { isAnswered: true, text: '{"goal": "g", "progress": ["p"]}', usage: USAGE } }
    })
    on('session.messages', () => ({
      value: [
        { role: 'user', text: 'ペインがほしい', uuid: 'u1', toolUses: [] },
        { role: 'assistant', text: '作りました。', uuid: 'a1', toolUses: [] },
        { role: 'user', text: '色を直して', uuid: 'u2', toolUses: [] },
        { role: 'assistant', text: '直しました。', uuid: 'a2', toolUses: [] },
        { role: 'user', text: '<task-notification>mods reloaded</task-notification>', uuid: 'n1', toolUses: [] },
        { role: 'user', text: '<local-command-caveat>x</local-command-caveat>', uuid: 'c1', toolUses: [] },
        { role: 'user', text: '<command-name>/model</command-name><command-args></command-args>', uuid: 'c2', toolUses: [] },
      ],
    }) as never)

    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await clock.settle()

    expect(asked.length).toBe(1)
    expect(thisTurn(asked[0])).toMatch(/色を直して/)
    expect(beforeIt(asked[0])).toMatch(/1\. ペインがほしい/)
    expect(asked[0]).toMatch(/直しました。/)
    expect(asked[0]).not.toMatch(/\/model|mods reloaded/)
    const widget = await $.ui.mount({ ...PANE, props: { ...PANE.props, placement: 'widget' }, surface: 'desktop' })
    expect((await widget.find({ type: 'Text', text: /ターン/ }))?.text).toMatch(/2ターン/)
    await widget.unmount()
  })

  test('a prompt nothing has answered yet is a turn still running', async ($, on) => {
    const clock = mock.clock(on)
    const asked: string[] = []
    on('command.register', () => ({ value: { command: 'session-summary' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.surfaces', () => ({ value: ['desktop'] }))
    on('process.run', () => ran('', 1))
    on('model.complete', (_, e) => {
      asked.push(e.prompt)
      return { value: { isAnswered: true, text: '{"goal": "g", "progress": ["p"]}', usage: USAGE } }
    })
    on('session.messages', () => ({
      value: [
        { role: 'user', text: 'ペインがほしい', uuid: 'u1', toolUses: [] },
        { role: 'assistant', text: '作りました。', uuid: 'a1', toolUses: [] },
        { role: 'user', text: '色を直して', uuid: 'u2', toolUses: [] },
      ],
    }) as never)

    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await clock.settle()

    expect(asked.length).toBe(1)
    expect(thisTurn(asked[0])).toMatch(/ペインがほしい/)
    expect(asked[0]).not.toMatch(/色を直して/)
    expect(asked[0]).toMatch(/今回のターンは 1/)
  })
})
