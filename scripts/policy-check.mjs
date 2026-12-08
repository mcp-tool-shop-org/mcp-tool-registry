import { readFile } from "fs/promises"
import { join, dirname, resolve } from "path"
import { fileURLToPath } from "url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const rootDir = join(__dirname, "..")

const ID_REGEX = /^[a-z0-9]+(-[a-z0-9]+)*$/
const TAG_REGEX = /^[a-z0-9-]+$/
const VALID_VERIFICATION_LEVELS = new Set(["none", "community", "official"])

export function checkToolPolicy(tool) {
  const violations = []

  if (!tool || typeof tool !== "object" || Array.isArray(tool)) {
    return ["Tool entry must be an object."]
  }

  const label = typeof tool.id === "string" && tool.id ? tool.id : "<unknown>"

  // 1. ID Format
  if (typeof tool.id !== "string" || !ID_REGEX.test(tool.id)) {
    violations.push(
      `Tool ID "${label}" must be lower-kebab-case (a-z, 0-9, -).`
    )
  }

  // 2. Description Quality
  if (typeof tool.description !== "string" || tool.description.length < 10) {
    violations.push(`Tool "${label}" description is too short (<10 chars).`)
  } else if (tool.description.toUpperCase().includes("TODO")) {
    violations.push(`Tool "${label}" description contains "TODO".`)
  }

  // 3. Repo URL
  if (typeof tool.repo !== "string" || !tool.repo.startsWith("https://")) {
    violations.push(`Tool "${label}" repo must be HTTPS.`)
  }

  // 4. Tags
  if (tool.tags !== undefined) {
    if (!Array.isArray(tool.tags)) {
      violations.push(`Tool "${label}" tags must be an array.`)
    } else {
      for (const tag of tool.tags) {
        if (typeof tag !== "string") {
          violations.push(`Tool "${label}" contains a non-string tag.`)
          continue
        }
        if (tag !== tag.toLowerCase()) {
          violations.push(`Tool "${label}" tag "${tag}" must be lowercase.`)
        }
        if (!TAG_REGEX.test(tag)) {
          violations.push(
            `Tool "${label}" tag "${tag}" contains invalid characters.`
          )
        }
      }
    }
  }

  // 5. Lifecycle Policy (Verification & Deprecation)
  if (
    tool.verification !== undefined &&
    (typeof tool.verification !== "string" ||
      !VALID_VERIFICATION_LEVELS.has(tool.verification))
  ) {
    violations.push(
      `Tool "${label}" has invalid verification level '${String(tool.verification)}'.`
    )
  }

  if (tool.deprecated === true) {
    if (
      typeof tool.deprecation_reason !== "string" ||
      !tool.deprecation_reason
    ) {
      violations.push(
        `Deprecated tool "${label}" must have a "deprecation_reason".`
      )
    }
    if (typeof tool.deprecated_at !== "string" || !tool.deprecated_at) {
      violations.push(
        `Deprecated tool "${label}" must have a "deprecated_at" ISO date (YYYY-MM-DD).`
      )
    }
  }

  const hasValidDeprecatedAt =
    typeof tool.deprecated_at === "string" &&
    !Number.isNaN(Date.parse(tool.deprecated_at))

  if (tool.deprecated_at !== undefined && !hasValidDeprecatedAt) {
    violations.push(`Tool "${label}" 'deprecated_at' must be a valid ISO date.`)
  }

  if (tool.sunset_at !== undefined) {
    const hasValidSunsetAt =
      typeof tool.sunset_at === "string" &&
      !Number.isNaN(Date.parse(tool.sunset_at))
    if (!hasValidSunsetAt) {
      violations.push(`Tool "${label}" 'sunset_at' must be a valid ISO date.`)
    } else if (
      hasValidDeprecatedAt &&
      new Date(tool.sunset_at) <= new Date(tool.deprecated_at)
    ) {
      violations.push(
        `Tool "${label}" 'sunset_at' must be strictly after 'deprecated_at'.`
      )
    }
  }

  return violations
}

export function checkRegistryPolicy(registry) {
  if (!registry || typeof registry !== "object" || Array.isArray(registry)) {
    return ["Registry must be an object."]
  }
  const tools = Array.isArray(registry.tools) ? registry.tools : []
  const violations = []
  for (const tool of tools) {
    violations.push(...checkToolPolicy(tool))
  }
  return violations
}

async function checkPolicy() {
  console.log("👮 Running policy check...")

  try {
    const registryPath = join(rootDir, "registry.json")
    const registry = JSON.parse(await readFile(registryPath, "utf-8"))
    const violations = checkRegistryPolicy(registry)

    for (const violation of violations) {
      console.error(`❌ Policy violation: ${violation}`)
    }

    if (violations.length > 0) {
      console.error(
        `❌ Tool Registry Policy Check failed with ${violations.length} violations.`
      )
      process.exit(1)
    }

    console.log("✅ Policy check passed.")
  } catch (err) {
    console.error("❌ Policy check execution error:", err)
    process.exit(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  checkPolicy()
}
