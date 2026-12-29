// tests/submission-guard.test.mjs
// Verifies submission PR ownership, bot-authored PR limits, and workflow hardening
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  extractLinkedIssueNumbers,
  evaluateSubmissionGuard,
  runSubmissionGuard
} from "../scripts/submission-guard.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.join(__dirname, "..")
const guardScript = path.join(rootDir, "scripts", "submission-guard.mjs")
const workflowPath = path.join(
  rootDir,
  ".github",
  "workflows",
  "operations.yml"
)

function makeFakeGh(fixtures) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-gh-"))
  const stateFile = path.join(dir, "calls.json")
  const fixtureFile = path.join(dir, "fixtures.json")
  fs.writeFileSync(fixtureFile, JSON.stringify(fixtures), "utf8")
  fs.writeFileSync(stateFile, "[]", "utf8")

  const shimJs = path.join(dir, "gh-shim.mjs")
  fs.writeFileSync(
    shimJs,
    `import fs from "node:fs"
const args = process.argv.slice(2)
const fixtures = JSON.parse(fs.readFileSync(${JSON.stringify(fixtureFile)}, "utf8"))
const calls = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, "utf8"))
const entry = { args }
if (args[0] === "issue" && args[1] === "comment") {
  const idx = args.indexOf("--body-file")
  if (idx !== -1 && args[idx + 1] && fs.existsSync(args[idx + 1])) {
    entry.commentBody = fs.readFileSync(args[idx + 1], "utf8")
  }
}
calls.push(entry)
fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(calls), "utf8")

if (args[0] === "issue" && args[1] === "list") {
  process.stdout.write(JSON.stringify(fixtures.openIssues || []))
} else if (args[0] === "pr" && args[1] === "list") {
  process.stdout.write(JSON.stringify(fixtures.openPrs || []))
} else if (args[0] === "issue" && args[1] === "view") {
  const num = args[2]
  const author = (fixtures.issueAuthors || {})[num]
  if (!author) {
    process.stderr.write(\`Issue #\${num} not found\\n\`)
    process.exit(1)
  }
  process.stdout.write(JSON.stringify({ author: { login: author } }))
} else if (args[0] === "issue" && (args[1] === "comment" || args[1] === "close")) {
  process.stdout.write("")
} else {
  process.stderr.write(\`Unexpected gh call: \${args.join(" ")}\\n\`)
  process.exit(1)
}
`,
    "utf8"
  )

  if (process.platform === "win32") {
    const cscPath =
      "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe"
    const csPath = path.join(dir, "gh-stub.cs")
    const exePath = path.join(dir, "gh.exe")
    const escapeCs = s => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
    fs.writeFileSync(
      csPath,
      `using System;
using System.Diagnostics;
using System.Text;
class Program {
  static string Quote(string arg) {
    if (arg.Length > 0 && arg.IndexOfAny(new char[] { ' ', '\\t', '\\"' }) == -1) return arg;
    var sb = new StringBuilder("\\"");
    int bs = 0;
    foreach (char c in arg) {
      if (c == '\\\\') { bs++; }
      else if (c == '"') { sb.Append('\\\\', bs * 2 + 1).Append('"'); bs = 0; }
      else { sb.Append('\\\\', bs).Append(c); bs = 0; }
    }
    sb.Append('\\\\', bs * 2).Append('"');
    return sb.ToString();
  }
  static int Main(string[] args) {
    var sb = new StringBuilder(Quote("${escapeCs(shimJs)}"));
    foreach (var a in args) sb.Append(' ').Append(Quote(a));
    var psi = new ProcessStartInfo("${escapeCs(process.execPath)}", sb.ToString());
    psi.UseShellExecute = false;
    using (var p = Process.Start(psi)) {
      p.WaitForExit();
      return p.ExitCode;
    }
  }
}
`,
      "utf8"
    )
    const compile = spawnSync(
      cscPath,
      ["/nologo", "/target:exe", `/out:${exePath}`, csPath],
      { encoding: "utf8" }
    )
    assert.equal(
      compile.status,
      0,
      `Failed to compile fake gh.exe: ${compile.stdout}\n${compile.stderr}`
    )
  } else {
    const shPath = path.join(dir, "gh")
    fs.writeFileSync(
      shPath,
      `#!/bin/sh\nexec "${process.execPath}" "${shimJs}" "$@"\n`,
      "utf8"
    )
    fs.chmodSync(shPath, 0o755)
  }

  return {
    dir,
    readCalls: () => JSON.parse(fs.readFileSync(stateFile, "utf8")),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  }
}

describe("extractLinkedIssueNumbers", () => {
  it("extracts exact issue numbers without partial prefix matches", () => {
    assert.deepEqual(extractLinkedIssueNumbers("Closes #10"), [10])
    assert.ok(!extractLinkedIssueNumbers("Closes #10").includes(1))
    assert.deepEqual(
      extractLinkedIssueNumbers("Automated PR.\n\nCloses #9\nCloses #12"),
      [9, 12]
    )
    assert.deepEqual(extractLinkedIssueNumbers("Closes #9 and Closes #9"), [9])
    assert.deepEqual(extractLinkedIssueNumbers(""), [])
    assert.deepEqual(extractLinkedIssueNumbers(null), [])
  })
})

describe("evaluateSubmissionGuard (Insight 49e2b9cd)", () => {
  const existingPrLegacy = {
    number: 10,
    headRefName: "tool/existing-open-pr-marker-id",
    body: "Automated PR generated from Issue #9.\n\nCloses #9",
    author: { login: "app/github-actions" },
    labels: [{ name: "auto-generated" }, { name: "needs-review" }]
  }
  const existingPrScoped = {
    ...existingPrLegacy,
    headRefName: "tool/existing-open-pr-marker-id-issue-9"
  }

  it("rejects contributor-b opening issue #11 for the same TOOL_ID (legacy and scoped branch)", () => {
    for (const pr of [existingPrLegacy, existingPrScoped]) {
      const result = evaluateSubmissionGuard({
        author: "contributor-b",
        issueNumber: 11,
        toolId: "existing-open-pr-marker-id",
        openIssues: [{ number: 11 }],
        openPrs: [pr],
        issueAuthors: { 9: "contributor-a" }
      })
      assert.equal(result.allowed, false)
      assert.equal(result.toolConflicts.length, 1)
      assert.equal(result.toolConflicts[0].number, 10)
      assert.match(result.message, /existing-open-pr-marker-id/)
      assert.match(result.message, /PR #10/)
    }
  })

  it("allows contributor-a editing issue #9 that owns open PR #10", () => {
    for (const pr of [existingPrLegacy, existingPrScoped]) {
      const result = evaluateSubmissionGuard({
        author: "contributor-a",
        issueNumber: 9,
        toolId: "existing-open-pr-marker-id",
        openIssues: [{ number: 9 }],
        openPrs: [pr],
        issueAuthors: { 9: "contributor-a" }
      })
      assert.equal(result.allowed, true)
      assert.equal(result.toolConflicts.length, 0)
      assert.equal(result.activeIssues.length, 0)
      assert.equal(result.activePrs.length, 0)
    }
  })

  it("rejects contributor-a opening a second issue #12 for a different TOOL_ID while bot-authored PR #10 is open", () => {
    const result = evaluateSubmissionGuard({
      author: "contributor-a",
      issueNumber: 12,
      toolId: "second-tool-id",
      openIssues: [{ number: 12 }],
      openPrs: [existingPrScoped],
      issueAuthors: { 9: "contributor-a" }
    })
    assert.equal(result.allowed, false)
    assert.equal(result.toolConflicts.length, 0)
    assert.equal(result.activePrs.length, 1)
    assert.equal(result.activePrs[0].number, 10)
    assert.match(result.message, /one active submission at a time/i)
    assert.match(result.message, /PR #10/)
  })

  it("uses exact boundary matching so Closes #10 does not count as owning issue #1", () => {
    const result = evaluateSubmissionGuard({
      author: "contributor-b",
      issueNumber: 1,
      toolId: "existing-open-pr-marker-id",
      openIssues: [{ number: 1 }],
      openPrs: [
        {
          number: 10,
          headRefName: "tool/existing-open-pr-marker-id-issue-10",
          body: "Automated PR.\n\nCloses #10",
          author: { login: "app/github-actions" },
          labels: [{ name: "auto-generated" }]
        }
      ],
      issueAuthors: { 10: "contributor-a" }
    })
    assert.equal(result.allowed, false)
    assert.equal(result.toolConflicts.length, 1)
  })

  it("rejects direct tool-submission PRs authored by the same contributor", () => {
    const result = evaluateSubmissionGuard({
      author: "contributor-a",
      issueNumber: 14,
      toolId: "brand-new-tool",
      openIssues: [{ number: 14 }],
      openPrs: [
        {
          number: 13,
          headRefName: "feat/manual-tool",
          body: "Manual PR",
          author: { login: "contributor-a" },
          labels: [{ name: "tool-submission" }]
        }
      ],
      issueAuthors: {}
    })
    assert.equal(result.allowed, false)
    assert.equal(result.activePrs.length, 1)
    assert.equal(result.activePrs[0].number, 13)
  })
})

describe("runSubmissionGuard validation and CLI subprocess", () => {
  it("fails closed when TOOL_ID is missing or invalid", () => {
    const missing = runSubmissionGuard(
      { ISSUE_AUTHOR: "contributor-a", ISSUE_NUMBER: "5" },
      {
        runGh: () => {
          throw new Error("gh should not be called")
        }
      }
    )
    assert.equal(missing.exitCode, 1)

    const invalid = runSubmissionGuard(
      {
        ISSUE_AUTHOR: "contributor-a",
        ISSUE_NUMBER: "5",
        TOOL_ID: "INVALID_ID!"
      },
      {
        runGh: () => {
          throw new Error("gh should not be called")
        }
      }
    )
    assert.equal(invalid.exitCode, 1)
  })

  it("rejects conflicting TOOL_ID via real CLI subprocess and cleans up temp comment file", () => {
    const fakeGh = makeFakeGh({
      openIssues: [{ number: 11 }],
      openPrs: [
        {
          number: 10,
          headRefName: "tool/existing-open-pr-marker-id",
          body: "Automated PR generated from Issue #9.\n\nCloses #9",
          author: { login: "app/github-actions" },
          labels: [{ name: "auto-generated" }, { name: "needs-review" }]
        }
      ],
      issueAuthors: { 9: "contributor-a" }
    })

    try {
      const pathKey =
        Object.keys(process.env).find(k => k.toLowerCase() === "path") || "PATH"
      const res = spawnSync(process.execPath, [guardScript], {
        cwd: rootDir,
        encoding: "utf8",
        env: {
          ...process.env,
          [pathKey]: `${fakeGh.dir}${path.delimiter}${process.env[pathKey] || ""}`,
          GH_HOST: "invalid.localhost",
          ISSUE_AUTHOR: "contributor-b",
          ISSUE_NUMBER: "11",
          TOOL_ID: "existing-open-pr-marker-id"
        }
      })

      assert.equal(
        res.status,
        1,
        `stderr: ${res.stderr}\nstdout: ${res.stdout}`
      )
      const calls = fakeGh.readCalls()
      const commentCall = calls.find(
        c => c.args[0] === "issue" && c.args[1] === "comment"
      )
      const closeCall = calls.find(
        c => c.args[0] === "issue" && c.args[1] === "close"
      )
      assert.ok(commentCall, "Expected gh issue comment call")
      assert.ok(closeCall, "Expected gh issue close call")
      assert.match(commentCall.commentBody, /PR #10/)
      assert.match(commentCall.commentBody, /existing-open-pr-marker-id/)

      const bodyFileIdx = commentCall.args.indexOf("--body-file")
      const tempCommentPath = commentCall.args[bodyFileIdx + 1]
      assert.equal(
        fs.existsSync(tempCommentPath),
        false,
        "Temp comment file must be removed after posting"
      )
    } finally {
      fakeGh.cleanup()
    }
  })

  it("allows editing the owning issue via real CLI subprocess", () => {
    const fakeGh = makeFakeGh({
      openIssues: [{ number: 9 }],
      openPrs: [
        {
          number: 10,
          headRefName: "tool/existing-open-pr-marker-id-issue-9",
          body: "Automated PR generated from Issue #9.\n\nCloses #9",
          author: { login: "app/github-actions" },
          labels: [{ name: "auto-generated" }, { name: "needs-review" }]
        }
      ],
      issueAuthors: { 9: "contributor-a" }
    })

    try {
      const pathKey =
        Object.keys(process.env).find(k => k.toLowerCase() === "path") || "PATH"
      const res = spawnSync(process.execPath, [guardScript], {
        cwd: rootDir,
        encoding: "utf8",
        env: {
          ...process.env,
          [pathKey]: `${fakeGh.dir}${path.delimiter}${process.env[pathKey] || ""}`,
          GH_HOST: "invalid.localhost",
          ISSUE_AUTHOR: "contributor-a",
          ISSUE_NUMBER: "9",
          TOOL_ID: "existing-open-pr-marker-id"
        }
      })

      assert.equal(
        res.status,
        0,
        `stderr: ${res.stderr}\nstdout: ${res.stdout}`
      )
      const calls = fakeGh.readCalls()
      assert.ok(calls.length >= 2, "Expected fake gh stub to be invoked")
      assert.equal(
        calls.some(c => c.args[1] === "comment" || c.args[1] === "close"),
        false
      )
    } finally {
      fakeGh.cleanup()
    }
  })
})

describe(".github/workflows/operations.yml hardening", () => {
  const workflow = fs.readFileSync(workflowPath, "utf8")

  it("passes TOOL_ID to submission-guard.mjs", () => {
    assert.match(
      workflow,
      /TOOL_ID:\s*\$\{\{\s*steps\.parse\.outputs\.tool_id\s*\}\}[\s\S]*?run:\s*node scripts\/submission-guard\.mjs/
    )
  })

  it("scopes submission branches to tool/${TOOL_ID}-issue-${ISSUE_NUMBER}", () => {
    assert.match(workflow, /tool\/\$\{TOOL_ID\}-issue-\$\{ISSUE_NUMBER\}/)
    assert.match(
      workflow,
      /const head = `tool\/\$\{toolId\}-issue-\$\{context\.issue\.number\}`;/
    )
  })

  it("uses --force-with-lease instead of raw git push -f", () => {
    assert.match(workflow, /git push --force-with-lease origin/)
    assert.doesNotMatch(workflow, /git push -f\b/)
  })

  it("validates Closes #<issue> before reusing an existing open PR", () => {
    assert.match(
      workflow,
      /new RegExp\(`\\\\bCloses #\$\{context\.issue\.number\}\\\\b`\)/
    )
    assert.match(workflow, /Refusing to reuse PR/)
  })
})
