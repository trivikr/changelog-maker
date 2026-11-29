import _debug from 'debug'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import commitStream from 'commit-stream'
import { isReleaseCommit } from './groups.js'

const debug = _debug('changelog-maker')
const execFileP = promisify(execFile)

// Commit date of the newest commit matched by `revs`, or '' if none match.
async function commitDate (...revs) {
  const { stdout } = await execFileP('git', ['log', '-1', '--format=%cI', ...revs])
  return stdout.trim()
}

async function refDate (option, ref) {
  try {
    if (ref.startsWith('-')) throw new Error()
    return await commitDate(ref, '--')
  } catch {
    throw new Error(`Unknown ${option}: ${JSON.stringify(ref)}`)
  }
}

function organiseCommits (argv, list) {
  if (argv['start-ref'] || argv.all) {
    if (argv['filter-release']) {
      list = list.filter((commit) => !isReleaseCommit(commit.summary))
    }

    return list
  }

  // filter commits to those _before_ 'working on ...'
  let started = false
  return list.filter((commit) => {
    if (started) {
      return false
    }

    if (isReleaseCommit(commit.summary)) {
      started = true
    }

    return !started
  })
}

export async function commitToList (ghId, argv) {
  const gitArgs = ['log', '--pretty=full']
  if (!argv.all) {
    const since = argv['start-ref'] !== undefined
      ? await refDate('--start-ref', argv['start-ref'])
      : await commitDate('--tags=v*.*.*') || await commitDate('--tags=*.*.*') || await commitDate('HEAD')
    gitArgs.push(`--since=${since}`)
  }
  if (argv['end-ref'] !== undefined) {
    gitArgs.push(`--until=${await refDate('--end-ref', argv['end-ref'])}`)
  }
  debug('git %o', gitArgs)

  let commitList = []
  const child = spawn('git', gitArgs, { stdio: ['ignore', 'pipe', 'inherit'] })
  const [[code, signal]] = await Promise.all([
    once(child, 'close'),
    pipeline(
      Readable.from(createInterface({ input: child.stdout, crlfDelay: Infinity })),
      commitStream(ghId.user, ghId.repo),
      async function * (source) {
        for await (const commit of source) {
          commitList.push(commit)
        }
      })
  ])
  if (code || signal) {
    throw new Error(`git command [git ${gitArgs.join(' ')}] exited with ${signal ? `signal ${signal}` : `code ${code}`}`)
  }
  commitList = organiseCommits(argv, commitList)
  return commitList
}
