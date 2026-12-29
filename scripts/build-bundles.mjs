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
  const tagIndex = new Map()
  for (const t of safeTools) {
    toolMap.set(t.id, t)
    if (!Array.isArray(t.tags)) continue
    for (const tag of t.tags) {
      let ids = tagIndex.get(tag)
      if (!ids) {
        ids = new Set()
        tagIndex.set(tag, ids)
      }
      ids.add(t.id)
    }
  }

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
        if (op === "OR") {
          for (const tag of rule.tags) {
            const ids = tagIndex.get(tag)
            if (!ids) continue
            for (const id of ids) includedTools.add(id)
          }
        } else {
          const uniqueTags = new Set(rule.tags)
          const postingSets = []
          let missingTag = false
          for (const tag of uniqueTags) {
            const ids = tagIndex.get(tag)
            if (!ids) {
              missingTag = true
              break
            }
            postingSets.push(ids)
          }
          if (!missingTag && postingSets.length > 0) {
            postingSets.sort((a, b) => a.size - b.size)
            const [smallest, ...rest] = postingSets
            for (const id of smallest) {
              if (rest.every(set => set.has(id))) {
                includedTools.add(id)
              }
            }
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
