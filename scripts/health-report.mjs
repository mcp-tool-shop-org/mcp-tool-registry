import { readFile, writeFile, readdir } from "fs/promises"
import { join, dirname, resolve } from "path"
import { fileURLToPath } from "url"
import { createHash } from "crypto"
import chalk from "chalk"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const rootDir = join(__dirname, "..")
const distDir = join(rootDir, "dist")
const bundlesDir = join(rootDir, "bundles")

export function computeHealthReport(
  registry,
  registryContent = "",
  bundles = Object.create(null)
) {
  const tools = Array.isArray(registry?.tools) ? registry.tools : []
  const safeBundles = Object.create(null)
  if (bundles && typeof bundles === "object") {
    for (const [k, v] of Object.entries(bundles)) {
      safeBundles[k] = v
    }
  }

  const stats = {
    generated_at: new Date().toISOString(),
    registry_hash: createHash("sha256")
      .update(typeof registryContent === "string" ? registryContent : "")
      .digest("hex"),
    totals: {
      tools: tools.length,
      bundles: Object.keys(safeBundles).length,
      active: tools.filter(t => t && !t.deprecated).length,
      deprecated: tools.filter(t => t && Boolean(t.deprecated)).length
    },
    bundles: safeBundles,
    tags: Object.create(null),
    ecosystems: Object.create(null)
  }

  for (const tool of tools) {
    if (!tool || typeof tool !== "object") continue
    const toolTags = Array.isArray(tool.tags) ? tool.tags : []
    for (const tag of toolTags) {
      if (typeof tag !== "string") continue
      stats.tags[tag] = (stats.tags[tag] || 0) + 1
    }

    if (typeof tool.ecosystem === "string" && tool.ecosystem) {
      stats.ecosystems[tool.ecosystem] =
        (stats.ecosystems[tool.ecosystem] || 0) + 1
    }
  }

  const recommendedFields = ["description", "tags", "ecosystem", "repo"]
  const quality = {
    missing_fields: Object.create(null),
    description_issues: []
  }

  for (const field of recommendedFields) {
    quality.missing_fields[field] = 0
  }

  for (const tool of tools) {
    if (!tool || typeof tool !== "object") continue
    for (const field of recommendedFields) {
      if (
        !tool[field] ||
        (Array.isArray(tool[field]) && tool[field].length === 0)
      ) {
        quality.missing_fields[field]++
      }
    }

    if (typeof tool.description === "string" && tool.description) {
      if (tool.description.length < 15) {
        quality.description_issues.push({
          id: tool.id,
          issue: "Too short (<15 chars)"
        })
      }
      if (tool.description.toLowerCase().includes("todo")) {
        quality.description_issues.push({
          id: tool.id,
          issue: "Contains 'TODO'"
        })
      }
    } else {
      quality.description_issues.push({
        id: tool.id,
        issue: "Missing description"
      })
    }
  }

  return { stats, quality }
}

export function evaluateSloGates(report) {
  const { stats, quality } = report
  const errors = []
  const warnings = []
  const totalTools = stats.totals.tools

  if (totalTools > 0) {
    Object.entries(quality.missing_fields).forEach(([field, count]) => {
      const pct = count / totalTools
      if (["description", "repo"].includes(field)) {
        if (pct > 0.05) {
          errors.push(
            `SLO Violation: >5% tools missing '${field}' (${(pct * 100).toFixed(1)}%)`
          )
        }
      } else if (pct > 0.1) {
        warnings.push(
          `Quality Warning: >10% tools missing '${field}' (${(pct * 100).toFixed(1)}%)`
        )
      }
    })

    const descPct = quality.description_issues.length / totalTools
    if (descPct > 0.05) {
      errors.push(
        `SLO Violation: >5% tools have description issues (${(descPct * 100).toFixed(1)}%)`
      )
    }

    const depRate = stats.totals.deprecated / totalTools
    if (depRate > 0.2) {
      errors.push(
        `Budget Exceeded: >20% tools are deprecated (${(depRate * 100).toFixed(1)}%)`
      )
    } else if (depRate > 0.1) {
      warnings.push(
        `Budget Warning: >10% tools are deprecated (${(depRate * 100).toFixed(1)}%)`
      )
    }
  }

  if (!stats.bundles["core"]) {
    errors.push("Critical: Core bundle is missing!")
  } else if (stats.bundles["core"].count < 5) {
    warnings.push(
      `Core bundle is suspiciously small (${stats.bundles["core"].count} tools)`
    )
  }

  return { errors, warnings }
}

async function generateHealthReport() {
  console.log("🩺 Generating registry health report...")

  try {
    // 1. Load Registry
    const registryPath = join(rootDir, "registry.json")
    const registryContent = await readFile(registryPath, "utf-8")
    const registry = JSON.parse(registryContent)
    const tools = registry.tools || []

    // 2. Load Bundles (Generated)
    const bundleFiles = (await readdir(bundlesDir)).filter(
      f => f.endsWith(".json") && !f.includes("rules")
    )

    const bundles = Object.create(null)
    for (const f of bundleFiles) {
      const content = await readFile(join(bundlesDir, f), "utf-8")
      const b = JSON.parse(content)
      bundles[b.id] = {
        count: b.tools.length,
        size_bytes: Buffer.byteLength(content, "utf8")
      }
    }

    // 3-4. Compute Stats & Quality Metrics
    const report = computeHealthReport(registry, registryContent, bundles)
    const { stats, quality } = report

    // 5. Output JSON
    await writeFile(
      join(distDir, "registry.report.json"),
      JSON.stringify(report, null, 2)
    )
    console.log("   ✅ Wrote dist/registry.report.json")

    // 6. Output Markdown
    const mdLines = [
      `# Registry Health Report`,
      ``,
      `**Generated At:** ${stats.generated_at}`,
      `**Registry Hash:** \`${stats.registry_hash.substring(0, 8)}\``,
      ``,
      `## 📊 Totals`,
      `- **Tools**: ${stats.totals.tools}`,
      `- **Active**: ${stats.totals.active}`,
      `- **Deprecated**: ${stats.totals.deprecated}`,
      `- **Bundles**: ${stats.totals.bundles}`,
      ``,
      `## 📦 Bundle Sizes`,
      `| Bundle | Count | Size |`,
      `| :--- | :--- | :--- |`,
      ...Object.entries(bundles).map(
        ([k, v]) =>
          `| ${k} | ${v.count} | ${(v.size_bytes / 1024).toFixed(2)} KB |`
      ),
      ``,
      `## ⚠️ Quality Check`,
      `### Missing Recommended Fields`,
      `| Field | Count | % |`,
      `| :--- | :--- | :--- |`,
      ...Object.entries(quality.missing_fields).map(([k, v]) => {
        const pct =
          tools.length > 0 ? ((v / tools.length) * 100).toFixed(1) : "0.0"
        return `| \`${k}\` | ${v} | ${pct}% |`
      }),
      ``,
      `### Description Issues`,
      quality.description_issues.length === 0
        ? "None!"
        : `Found **${quality.description_issues.length}** description issues.`,
      ``,
      `## 🏷️ Top Tags`,
      Object.entries(stats.tags)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([k, v]) => `- **${k}**: ${v}`)
        .join("\n")
    ]

    await writeFile(join(distDir, "REGISTRY_HEALTH.md"), mdLines.join("\n"))
    console.log("   ✅ Wrote dist/REGISTRY_HEALTH.md")

    // 7. SLO Check (Optional CLI flag --check-slo)
    if (process.argv.includes("--check-slo")) {
      console.log(chalk.bold("🛡️  Running Quality Gates & SLO Checks..."))
      const { errors, warnings } = evaluateSloGates(report)

      if (warnings.length > 0) {
        console.log(chalk.yellow("⚠️  Quality Warnings:"))
        warnings.forEach(w => console.log(chalk.yellow(`   - ${w}`)))
      }

      if (errors.length > 0) {
        console.error(chalk.red("❌ Quality Gate Failed:"))
        errors.forEach(e => console.error(chalk.red(`   - ${e}`)))
        process.exit(1)
      } else {
        console.log(chalk.green("   ✅ All Quality Gates passed."))
      }
    }
  } catch (error) {
    console.error("❌ Error generating health report:", error)
    process.exit(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  generateHealthReport()
}
