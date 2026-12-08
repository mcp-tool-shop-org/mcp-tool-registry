import { readFile, writeFile, readdir } from "fs/promises"
import { join, dirname, resolve } from "path"
import { fileURLToPath } from "url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const rootDir = join(__dirname, "..")
const rulesDir = join(rootDir, "bundles", "rules")
const bundlesDir = join(rootDir, "bundles")

export function evaluateBundleRules(tools, ruleSet, fallbackId = "") {
  const safeTools = Array.isArray(tools)
    ? tools.filter(t => t && typeof t === "object" && typeof t.id === "string")
    : []
  const toolMap = new Map()
  for (const t of safeTools) toolMap.set(t.id, t)

  const includedTools = new Set()
  const warnings = []

  // Inclusion Logic
  if (ruleSet && Array.isArray(ruleSet.rules)) {
    for (const rule of ruleSet.rules) {
      if (!rule || typeof rule !== "object") continue
      if (Array.isArray(rule.ids)) {
        for (const id of rule.ids) {
          if (toolMap.has(id)) includedTools.add(id)
          else warnings.push(`Rule references unknown tool ID "${String(id)}"`)
        }
      }

      if (Array.isArray(rule.tags) && rule.tags.length > 0) {
        const op = rule.operator || "OR"
        for (const tool of safeTools) {
          const toolTags = Array.isArray(tool.tags) ? tool.tags : []
          if (op === "OR") {
            if (rule.tags.some(t => toolTags.includes(t)))
              includedTools.add(tool.id)
          } else {
            if (rule.tags.every(t => toolTags.includes(t)))
              includedTools.add(tool.id)
          }
        }
      }
    }
  }

  // Exclusion Logic
  if (ruleSet && ruleSet.exclude && typeof ruleSet.exclude === "object") {
    if (Array.isArray(ruleSet.exclude.ids)) {
      for (const id of ruleSet.exclude.ids) includedTools.delete(id)
    }

    if (ruleSet.exclude.deprecated === true) {
      for (const id of Array.from(includedTools)) {
        const tool = toolMap.get(id)
        if (tool && tool.deprecated) includedTools.delete(id)
      }
    }
  }

  const finalIds = Array.from(includedTools).sort()
  return {
    bundle: {
      id: (ruleSet && ruleSet.name) || fallbackId,
      description: (ruleSet && ruleSet.description) || "",
      tools: finalIds
    },
    warnings
  }
}

async function buildBundles() {
  console.log("📦 Generating bundles from rules...")

  try {
    const registryPath = join(rootDir, "registry.json")
    const registry = JSON.parse(await readFile(registryPath, "utf-8"))
    const tools = registry.tools || []

    const ruleFiles = (await readdir(rulesDir)).filter(f =>
      f.endsWith(".rules.json")
    )

    for (const ruleFile of ruleFiles) {
      console.log(`   - Processing ${ruleFile}...`)
      const rulePath = join(rulesDir, ruleFile)
      const ruleSet = JSON.parse(await readFile(rulePath, "utf-8"))

      const { bundle: bundleOutput, warnings } = evaluateBundleRules(
        tools,
        ruleSet,
        ruleFile.replace(".rules.json", "")
      )

      for (const warning of warnings) {
        console.warn(`     ⚠️  Warning: ${warning}`)
      }

      const outputPath = join(bundlesDir, `${bundleOutput.id}.json`)
      await writeFile(outputPath, JSON.stringify(bundleOutput, null, 2))
      console.log(
        `     ✅ Generated ${bundleOutput.id}.json with ${bundleOutput.tools.length} tools.`
      )
    }

    console.log("✅ All bundles generated successfully.")
  } catch (error) {
    console.error("❌ Error building bundles:", error)
    process.exit(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  buildBundles()
}
