// scripts/submission-guard.mjs
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const AUTHOR_RE = /^[a-zA-Z0-9-]+(\[bot\])?$/
const ISSUE_NUMBER_RE = /^[1-9]\d*$/
const TOOL_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/
const CLOSES_ISSUE_RE = /\bCloses #(\d+)\b/g
const REPO_SLUG_RE = /^([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._-]+)$/
const ISSUE_LOOKUP_BATCH_SIZE = 100

export function extractLinkedIssueNumbers(body) {
  if (typeof body !== "string" || body.length === 0) return []
  const linked = []
  const seen = new Set()
  for (const match of body.matchAll(CLOSES_ISSUE_RE)) {
    const num = Number.parseInt(match[1], 10)
    if (!seen.has(num)) {
      seen.add(num)
      linked.push(num)
    }
  }
  return linked
}

function hasLabel(item, labelName) {
  if (!Array.isArray(item?.labels)) return false
  return item.labels.some(label =>
    typeof label === "string" ? label === labelName : label?.name === labelName
  )
}

function sameLogin(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false
  return a.toLowerCase() === b.toLowerCase()
}

function isSameSubmissionPr(pr, issueNum, toolId) {
  const head = pr.headRefName || ""
  return (
    head === `tool/${toolId}` || head === `tool/${toolId}-issue-${issueNum}`
  )
}

export function evaluateSubmissionGuard({
  author,
  issueNumber,
  toolId,
  openIssues = [],
  openPrs = [],
  issueAuthors = {}
}) {
  const issueNum =
    typeof issueNumber === "number"
      ? issueNumber
      : Number.parseInt(issueNumber, 10)

  const activeIssues = openIssues.filter(i => i.number !== issueNum)
  const toolConflicts = []
  const activePrs = []
  const seenActivePrs = new Set()

  const addActivePr = pr => {
    if (!seenActivePrs.has(pr.number)) {
      seenActivePrs.add(pr.number)
      activePrs.push(pr)
    }
  }

  for (const pr of openPrs) {
    const linkedIssues = extractLinkedIssueNumbers(pr.body)
    const closesCurrentIssue = linkedIssues.includes(issueNum)

    // Same-issue edit allowance: only skip when the PR belongs to both
    // this exact issue AND the submitted tool ID (prevents editing an issue's
    // tool ID to spawn extra PRs squatting unclaimed IDs).
    if (closesCurrentIssue && isSameSubmissionPr(pr, issueNum, toolId)) {
      continue
    }

    const head = pr.headRefName || ""
    const matchesToolBranch =
      head === `tool/${toolId}` || head.startsWith(`tool/${toolId}-issue-`)
    if (matchesToolBranch) {
      toolConflicts.push(pr)
    }

    const isDirectSubmissionPr =
      hasLabel(pr, "tool-submission") && sameLogin(pr.author?.login, author)
    if (isDirectSubmissionPr) {
      addActivePr(pr)
      continue
    }

    if (hasLabel(pr, "auto-generated")) {
      const authoredLinkedIssue = linkedIssues.some(num => {
        const linkedAuthor =
          issueAuthors[num] ??
          issueAuthors[String(num)] ??
          (num === issueNum ? author : undefined)
        return sameLogin(linkedAuthor, author)
      })
      if (authoredLinkedIssue) {
        addActivePr(pr)
      }
    }
  }

  const allowed =
    toolConflicts.length === 0 &&
    activeIssues.length === 0 &&
    activePrs.length === 0

  let message = null
  if (!allowed) {
    const sections = []
    if (toolConflicts.length > 0) {
      sections.push(
        `A submission PR for tool ID \`${toolId}\` is already open:\n\n${toolConflicts
          .map(p => `- PR #${p.number} (\`${p.headRefName}\`)`)
          .join("\n")}`
      )
    }
    const existingActive = [
      ...activeIssues.map(i => `- Issue #${i.number}`),
      ...activePrs.map(p => `- PR #${p.number}`)
    ]
    if (existingActive.length > 0) {
      sections.push(
        `To ensure fair review times for everyone, we limit each contributor to **one active submission at a time**. Please resolve or close your existing submissions before opening a new one:\n\n${existingActive.join("\n")}`
      )
    }

    message = `
Hello @${author}! 👋

Thanks for your interest in contributing to the MCP Tool Registry.

${sections.join("\n\n")}

This issue will be closed automatically. Please reopen it once the conflicting or existing submissions are merged or closed.
`
  }

  return {
    allowed,
    toolConflicts,
    activeIssues,
    activePrs,
    message
  }
}

function defaultRunGh(args) {
  try {
    return execFileSync("gh", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    }).trim()
  } catch (error) {
    if (error.stderr) console.error(error.stderr)
    throw error
  }
}

function resolveRepository(env, runGh) {
  const repoEnv = env.GITHUB_REPOSITORY
  if (repoEnv) {
    const match = REPO_SLUG_RE.exec(repoEnv)
    if (match) {
      return { owner: match[1], name: match[2] }
    }
  }
  const repoJson = runGh(["repo", "view", "--json", "owner,name"])
  const repoData = JSON.parse(repoJson)
  const owner = repoData?.owner?.login
  const name = repoData?.name
  if (
    typeof owner !== "string" ||
    typeof name !== "string" ||
    !REPO_SLUG_RE.test(`${owner}/${name}`)
  ) {
    throw new Error("Could not determine repository owner/name for lookup.")
  }
  return { owner, name }
}

export function fetchIssueAuthorsBatch(
  issueNumbers,
  { env = process.env, runGh = defaultRunGh } = {}
) {
  const uniqueNumbers = [
    ...new Set(issueNumbers.filter(n => Number.isSafeInteger(n) && n > 0))
  ]
  if (uniqueNumbers.length === 0) return {}

  const { owner, name } = resolveRepository(env, runGh)
  const issueAuthors = {}

  for (let i = 0; i < uniqueNumbers.length; i += ISSUE_LOOKUP_BATCH_SIZE) {
    const batch = uniqueNumbers.slice(i, i + ISSUE_LOOKUP_BATCH_SIZE)
    const fields = batch
      .map(num => `i${num}: issue(number: ${num}) { number author { login } }`)
      .join("\n")
    const query = `query($owner: String!, $repo: String!) {\n  repository(owner: $owner, name: $repo) {\n${fields}\n  }\n}`

    const responseJson = runGh([
      "api",
      "graphql",
      "-f",
      `owner=${owner}`,
      "-f",
      `repo=${name}`,
      "-f",
      `query=${query}`
    ])
    const response = JSON.parse(responseJson)
    if (Array.isArray(response?.errors) && response.errors.length > 0) {
      const msg = response.errors
        .map(e => e?.message || "GraphQL error")
        .join("; ")
      throw new Error(`GraphQL issue lookup failed: ${msg}`)
    }
    const repoNode = response?.data?.repository
    if (!repoNode || typeof repoNode !== "object") {
      throw new Error("GraphQL issue lookup returned no repository data.")
    }
    for (const num of batch) {
      const issueData = repoNode[`i${num}`]
      if (issueData?.author?.login) {
        issueAuthors[num] = issueData.author.login
      }
    }
  }

  return issueAuthors
}

export function runSubmissionGuard(env = process.env, deps = {}) {
  const runGh = deps.runGh || defaultRunGh
  const author = env.ISSUE_AUTHOR
  const issueNumber = env.ISSUE_NUMBER
  const toolId = env.TOOL_ID

  if (!author || !issueNumber || !toolId) {
    console.error(
      "Error: ISSUE_AUTHOR, ISSUE_NUMBER, and TOOL_ID env vars required."
    )
    return { allowed: false, exitCode: 1 }
  }

  if (!AUTHOR_RE.test(author)) {
    console.error(`Error: Invalid ISSUE_AUTHOR format: ${author}`)
    return { allowed: false, exitCode: 1 }
  }

  if (!ISSUE_NUMBER_RE.test(issueNumber)) {
    console.error(`Error: Invalid ISSUE_NUMBER format: ${issueNumber}`)
    return { allowed: false, exitCode: 1 }
  }

  if (!TOOL_ID_RE.test(toolId)) {
    console.error(`Error: Invalid TOOL_ID format: ${toolId}`)
    return { allowed: false, exitCode: 1 }
  }

  const issueNum = Number.parseInt(issueNumber, 10)
  console.log(
    `🔍 Checking for active submissions by @${author} and conflicts for ${toolId}...`
  )

  try {
    // 1. Check for other open issues with label 'tool-submission' by author
    const issuesJson = runGh([
      "issue",
      "list",
      "--author",
      author,
      "--label",
      "tool-submission",
      "--state",
      "open",
      "--json",
      "number",
      "--limit",
      "100"
    ])
    const openIssues = JSON.parse(issuesJson)

    // 2. Fetch open PRs to check tool ID ownership and active submissions
    const prsJson = runGh([
      "pr",
      "list",
      "--state",
      "open",
      "--json",
      "number,headRefName,body,author,labels",
      "--limit",
      "100"
    ])
    const openPrs = JSON.parse(prsJson)

    // 3. Batch-resolve linked issue authors for open auto-generated PRs
    const linkedIssuesToLookup = new Set()
    for (const pr of openPrs) {
      if (!hasLabel(pr, "auto-generated")) continue
      const linkedIssues = extractLinkedIssueNumbers(pr.body)
      for (const num of linkedIssues) {
        if (num !== issueNum) {
          linkedIssuesToLookup.add(num)
        }
      }
    }

    const issueAuthors = fetchIssueAuthorsBatch([...linkedIssuesToLookup], {
      env,
      runGh
    })
    issueAuthors[issueNum] = author

    const decision = evaluateSubmissionGuard({
      author,
      issueNumber: issueNum,
      toolId,
      openIssues,
      openPrs,
      issueAuthors
    })

    if (!decision.allowed) {
      const conflictCount =
        decision.toolConflicts.length +
        decision.activeIssues.length +
        decision.activePrs.length
      console.error(
        `❌ Submission rejected (${conflictCount} conflict(s)/active submission(s)).`
      )

      const tempFile = path.join(
        os.tmpdir(),
        `submission-comment-${process.pid}-${Date.now()}-${randomUUID()}.md`
      )
      fs.writeFileSync(tempFile, decision.message, "utf8")

      try {
        runGh(["issue", "comment", issueNumber, "--body-file", tempFile])
        runGh(["issue", "close", issueNumber, "--reason", "not planned"])
      } finally {
        if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile)
      }

      return { ...decision, exitCode: 1 }
    }

    console.log("✅ No conflicting submissions found.")
    return { ...decision, exitCode: 0 }
  } catch (error) {
    console.error("An error occurred during verification:", error.message)
    return { allowed: false, exitCode: 1 }
  }
}

const __filename = fileURLToPath(import.meta.url)
const isMain = (() => {
  if (!process.argv[1]) return false
  const entry = path.resolve(process.argv[1])
  return process.platform === "win32"
    ? entry.toLowerCase() === __filename.toLowerCase()
    : entry === __filename
})()

if (isMain) {
  const result = runSubmissionGuard()
  process.exit(result.exitCode)
}
