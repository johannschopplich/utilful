import type { CliResult } from './testing'
import { describe, expect, it } from 'vitest'
import { defineCommand } from './command'
import { CliError } from './errors'
import { createCliHarness } from './testing'

const STACK_FRAME = /^\s+at \S+/m

class ProbeError extends Error {}

const buildCommand = defineCommand({
  meta: { name: 'build', description: 'Build the entry file' },
  args: {
    file: { type: 'positional', description: 'The entry file', required: true },
    'out-dir': { type: 'string', alias: 'd', description: 'Output directory' },
    watch: { type: 'boolean', description: 'Rebuild on change', default: true },
  },
  run({ args }) {
    process.stdout.write(`${JSON.stringify(args)}\n`)
  },
})

let failure: unknown

const failCommand = defineCommand({
  meta: { name: 'fail', description: 'Throw whatever the test asked for' },
  run() {
    throw failure
  },
})

const mainCommand = defineCommand({
  meta: { name: 'probe', version: '1.2.3', description: 'A command tree to drive the runner with' },
  subCommands: { build: buildCommand, fail: failCommand },
})

const countCommand = defineCommand({
  meta: { name: 'count' },
  args: {
    file: { type: 'positional', required: true },
  },
  allowExtraPositionals: true,
  subCommands: { build: buildCommand },
  run({ args }) {
    process.stdout.write(`count ${args._.join(' ')}\n`)
  },
})

const { runCli } = createCliHarness(mainCommand, {
  expectedErrors: [ProbeError],
  describe: (error) => (error instanceof ProbeError ? `Probe: ${error.message}` : undefined),
})

const { runCli: runCountCli } = createCliHarness(countCommand)

async function reportFor(error: unknown, argv: string[] = []): Promise<CliResult> {
  failure = error
  return runCli(['fail', ...argv])
}

describe('error reporting', () => {
  it('prints a CliError as its message alone', async () => {
    const { stderr } = await reportFor(new CliError('Not a directory: /tmp/missing'))

    expect(stderr).toContain('Not a directory: /tmp/missing')
    expect(stderr).not.toMatch(STACK_FRAME)
  })

  it('exits with code 1 after a CliError', async () => {
    const { exitCode } = await reportFor(new CliError('Not a directory: /tmp/missing'))

    expect(exitCode).toBe(1)
  })

  it('adds the stack to a CliError with --verbose', async () => {
    const { stderr } = await reportFor(new CliError('Not a directory: /tmp/missing'), ['--verbose'])

    expect(stderr).toMatch(STACK_FRAME)
  })

  it('adds the stacks of the causes to a CliError with --verbose', async () => {
    const error = new CliError('Configuration file failed to load', {
      cause: new Error('Cannot find module'),
    })

    const { stderr } = await reportFor(error, ['--verbose'])

    expect(stderr).toMatch(/Caused by: Error: Cannot find module\n {4}at /)
  })

  it('omits the stack of an ArgumentError even with --verbose', async () => {
    const { stderr } = await runCli(['build', '--verbose'])

    expect(stderr).toContain('Missing required positional argument: FILE')
    expect(stderr).not.toMatch(STACK_FRAME)
  })

  it('exits with code 1 after an ArgumentError', async () => {
    const { exitCode } = await runCli(['build'])

    expect(exitCode).toBe(1)
  })

  it('prints the stack of a TypeError without --verbose', async () => {
    const { stderr } = await reportFor(new TypeError('entries.map is not a function'))

    expect(stderr).toContain('entries.map is not a function')
    expect(stderr).toMatch(STACK_FRAME)
  })

  it('omits the stack of an error class in expectedErrors', async () => {
    const { stderr } = await reportFor(new ProbeError('probe failed'))

    expect(stderr).not.toMatch(STACK_FRAME)
  })

  it('prints the text `describe` returns for an error', async () => {
    const { stderr } = await reportFor(new ProbeError('probe failed'))

    expect(stderr).toContain('Probe: probe failed')
  })

  it('omits the stack of an error with code ENOENT', async () => {
    const { stderr } = await reportFor(
      Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }),
    )

    expect(stderr).toContain('ENOENT')
    expect(stderr).not.toMatch(STACK_FRAME)
  })

  it('prints the stack of an error with code ERR_INVALID_ARG_TYPE', async () => {
    const { stderr } = await reportFor(
      Object.assign(new TypeError('The "path" argument must be of type string'), {
        code: 'ERR_INVALID_ARG_TYPE',
      }),
    )

    expect(stderr).toMatch(STACK_FRAME)
  })

  it('names each cause of a CliError without its stack', async () => {
    const cause = new Error('permission denied', {
      cause: new RangeError('mode out of range'),
    })
    const { stderr } = await reportFor(new CliError('Cannot read the input', { cause }))

    expect(stderr).toContain(
      'Cannot read the input\n\nCaused by: Error: permission denied\nCaused by: RangeError: mode out of range',
    )
    expect(stderr).not.toMatch(STACK_FRAME)
  })

  it.each([
    ['repeats', (message: string) => message],
    ['quotes', (message: string) => `Cannot parse the options: ${message}`],
  ])('leaves out a cause whose message the printed message %s', async (_, wrap) => {
    const cause = new TypeError('Invalid delimiter "x"', {
      cause: new Error('not one of , | \\t'),
    })
    const { stderr } = await reportFor(new CliError(wrap(cause.message), { cause }))

    expect(stderr.match(/Invalid delimiter/g)).toHaveLength(1)
    expect(stderr).toContain('Caused by: Error: not one of')
  })

  it('leaves out a cause whose message a printed cause quotes', async () => {
    const cause = new Error('[POST] "https://api.example.com": <no response> fetch failed', {
      cause: new TypeError('fetch failed', {
        cause: new Error('connect ECONNREFUSED'),
      }),
    })
    const { stderr } = await reportFor(new CliError('Cannot create the cache', { cause }))

    expect(stderr).toContain(
      'Caused by: Error: [POST] "https://api.example.com": <no response> fetch failed\nCaused by: Error: connect ECONNREFUSED',
    )
  })

  it('names a cause without a message by its name', async () => {
    const { stderr } = await reportFor(
      new CliError('Cannot read the input', {
        cause: new DOMException('', 'AbortError'),
      }),
    )

    expect(stderr).toMatch(/Caused by: AbortError$/m)
  })

  it('names each cause of a cyclic chain once', async () => {
    const error = new CliError('Cannot read the input')
    error.cause = new Error('permission denied', { cause: error })
    const { stderr } = await reportFor(error)

    expect(stderr.match(/Caused by/g)).toHaveLength(1)
  })

  it('prints a thrown string as it is', async () => {
    const { stderr } = await reportFor('plain string failure')

    expect(stderr).toContain('plain string failure')
  })

  it('exits with code 1 after a thrown string', async () => {
    const { exitCode } = await reportFor('plain string failure')

    expect(exitCode).toBe(1)
  })
})

describe('help', () => {
  it('writes usage to stdout with --help', async () => {
    const { stdout, stderr, exitCode } = await runCli(['--help'])

    expect(stdout).toContain('USAGE')
    expect(stderr).toBe('')
    expect(exitCode).toBe(0)
  })

  it('writes usage to stderr after an unknown command', async () => {
    const { stdout, stderr } = await runCli(['biuld'])

    expect(stdout).toBe('')
    expect(stderr).toContain('USAGE')
  })

  it('writes usage to stderr after a missing <FILE>', async () => {
    const { stdout, stderr } = await runCli(['build'])

    expect(stdout).toBe('')
    expect(stderr).toContain('USAGE')
  })
})

describe('verbose', () => {
  it('accepts --verbose on a command that does not declare it', async () => {
    const { stdout, exitCode } = await runCountCli(['a.txt', '--verbose'])

    expect(stdout).toBe('count a.txt\n')
    expect(exitCode).toBe(0)
  })
})

describe('version', () => {
  it('writes the version with build --version', async () => {
    const { stdout } = await runCli(['build', '--version'])

    expect(stdout).toBe('1.2.3\n')
  })

  it('writes the version of the nearest command that declares one', async () => {
    const { runCli: runPluginCli } = createCliHarness(
      defineCommand({
        meta: { version: '1.2.3' },
        subCommands: {
          plugin: defineCommand({
            meta: { version: '2.0.0' },
            run() {},
          }),
        },
      }),
    )

    const { stdout } = await runPluginCli(['plugin', '--version'])

    expect(stdout).toBe('2.0.0\n')
  })

  it('rejects --version as an unknown option in a tree without a version', async () => {
    const { stderr } = await runCountCli(['a.txt', '--version'])

    expect(stderr).toContain("Unknown option '--version'")
  })
})

describe('dispatch', () => {
  it('passes an --out-dir given before build on to build', async () => {
    const { stdout } = await runCli(['--out-dir', 'out', 'build', 'x.js'])

    expect(JSON.parse(stdout)).toMatchObject({ 'out-dir': 'out', file: 'x.js' })
  })

  it('reads fail after --out-dir as its value, not a command', async () => {
    const { stdout } = await runCli(['build', '--out-dir', 'fail', 'x.js'])

    expect(JSON.parse(stdout)).toMatchObject({ 'out-dir': 'fail', file: 'x.js' })
  })

  it('never reads build past -- as a command name', async () => {
    const { stderr } = await runCli(['--', 'build'])

    expect(stderr).toContain('Missing command')
  })

  it('rejects an empty argv with Missing command', async () => {
    const { stderr } = await runCli([])

    expect(stderr).toContain('Missing command')
  })

  it('rejects biuld as an unknown command', async () => {
    const { stderr } = await runCli(['biuld', 'x.js'])

    expect(stderr).toContain('Unknown command: biuld')
  })

  it('exits with code 1 after an unknown command', async () => {
    const { exitCode } = await runCli(['biuld', 'x.js'])

    expect(exitCode).toBe(1)
  })

  it('reads build after a.txt as an operand, not a command', async () => {
    const { stdout } = await runCountCli(['a.txt', 'build'])

    expect(stdout).toBe('count a.txt build\n')
  })
})
