// scripts/patch-registry.mjs
// Usage: node scripts/patch-registry.mjs --from-env
// Expects JSON payload in env var: TOOL_SUBMISSION

import { readFile, writeFile } from "fs/promises"
import { join, dirname, resolve } from "path"
import { fileURLToPath } from "url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const rootDir = join(__dirname, "..")
const registryPath = join(rootDir, "registry.json")

const ID_REGEX = /^[a-z0-9]+(-[a-z0-9]+)*$/

export function normalizeSubmission(submission) {
  if (
    !submission ||
    typeof submission !== "object" ||
    Array.isArray(submission)
  ) {
    throw new Error("Submission must be a JSON object")
  }

  // 1. Validate Input Basics
  if (typeof submission.id !== "string" || !ID_REGEX.test(submission.id)) {
    throw new Error(`Invalid ID format: ${String(submission.id)}`)
  }
  if (
    typeof submission.name !== "string" ||
    !submission.name.trim() ||
    typeof submission.description !== "string" ||
    !submission.description.trim() ||
    typeof submission.repo !== "string" ||
    !submission.repo.trim()
  ) {
    throw new Error("Missing required fields")
  }

  if (!submission.repo.startsWith("https://")) {
    throw new Error("Repository URL must use HTTPS")
  }

  // Normalize tags
  let tags = []
  if (typeof submission.tags === "string") {
    tags = submission.tags
      .split(",")
      .map(t => t.trim().toLowerCase())
      .filter(Boolean)
  } else if (Array.isArray(submission.tags)) {
    tags = submission.tags
      .filter(t => typeof t === "string")
      .map(t => t.trim().toLowerCase())
      .filter(Boolean)
  }

  // Parse Install (safely)
  let install
  if (typeof submission.install === "string") {
    try {
      install = JSON.parse(submission.install)
    } catch {
      throw new Error("Invalid JSON in install field")
    }
  } else {
    install = submission.install
  }

  if (!install || typeof install !== "object" || Array.isArray(install)) {
    throw new Error("Install field must be a JSON object")
  }

  return {
    id: submission.id,
    name: submission.name,
    description: submission.description,
    repo: submission.repo,
    install,
    tags
  }
}

export function applySubmission(registry, submission) {
  const newTool = normalizeSubmission(submission)
  const existingTools = Array.isArray(registry?.tools)
    ? [...registry.tools]
    : []

  const existingIndex = existingTools.findIndex(t => t && t.id === newTool.id)
  if (existingIndex >= 0) {
    existingTools[existingIndex] = {
      ...existingTools[existingIndex],
      ...newTool
    }
  } else {
    existingTools.push(newTool)
  }

  existingTools.sort((a, b) =>
    String(a?.id ?? "").localeCompare(String(b?.id ?? ""))
  )

  return {
    ...registry,
    tools: existingTools
  }
}

async function main() {
  try {
    console.log("🔧 Starting Registry Patch...")

    const payloadStr = process.env.TOOL_SUBMISSION
    if (!payloadStr) {
      throw new Error("Missing TOOL_SUBMISSION environment variable")
    }

    const submission = JSON.parse(payloadStr)
    console.log(`   Processing submission for ID: ${submission.id}`)

    // Load Registry
    const registryContent = await readFile(registryPath, "utf-8")
    const registry = JSON.parse(registryContent)

    const updatedRegistry = applySubmission(registry, submission)

    // Write Registry
    await writeFile(registryPath, JSON.stringify(updatedRegistry, null, 2))
    console.log("   ✅ registry.json updated")

    if (submission.bundle && submission.bundle !== "none") {
      console.log(
        `   ℹ️  User requested bundle: ${submission.bundle}. Ensure tags match bundle rules.`
      )
    }
  } catch (error) {
    console.error("❌ Error patching registry:", error.message)
    process.exit(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  main()
}
