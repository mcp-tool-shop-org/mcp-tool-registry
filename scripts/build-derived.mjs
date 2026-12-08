import { readFile, writeFile, mkdir, readdir } from "fs/promises"
import { join, dirname, resolve } from "path"
import { fileURLToPath } from "url"
import { createHash } from "crypto"
import { execSync } from "child_process"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = join(__dirname, "..")
const distDir = join(rootDir, "dist")
const curationDir = join(rootDir, "curation")

export function tokenize(text) {
  if (typeof text !== "string" || !text) return []
  return text
    .toLowerCase()
    .split(/[\s\-_,]+/)
    .filter(t => t.length > 2)
    .sort()
}

export function buildIndexEntries(tools, bundleMap = new Map()) {
  const safeTools = Array.isArray(tools) ? tools : []
  const sortedTools = [...safeTools].sort((a, b) =>
    String(a?.id ?? "").localeCompare(String(b?.id ?? ""))
  )

  return sortedTools.map(tool => {
    const id = typeof tool?.id === "string" ? tool.id : ""
    const name = typeof tool?.name === "string" ? tool.name : ""
    const description =
      typeof tool?.description === "string" ? tool.description : ""
    const tags = Array.isArray(tool?.tags)
      ? tool.tags.filter(t => typeof t === "string")
      : []

    const keywords = new Set([
      ...tokenize(name),
      ...tokenize(description),
      ...tags.map(t => t.toLowerCase())
    ])

    const membership = bundleMap.has(id)
      ? Array.from(bundleMap.get(id)).sort()
      : []

    return {
      id,
      name,
      description,
      verification:
        typeof tool?.verification === "string" ? tool.verification : "none",
      keywords: Array.from(keywords).sort(),
      tags: [...tags].sort(),
      bundle_membership: membership,
      capabilities: []
    }
  })
}

export function buildCapabilitiesMap(tools) {
  const safeTools = Array.isArray(tools) ? tools : []
  const capabilitiesMap = Object.create(null)

  for (const tool of safeTools) {
    if (!tool || typeof tool.id !== "string") continue
    const toolCaps = Array.isArray(tool.capabilities) ? tool.capabilities : []
    for (const cap of toolCaps) {
      if (typeof cap !== "string" || !cap) continue
      const capKey = cap.toLowerCase()
      if (!capabilitiesMap[capKey]) capabilitiesMap[capKey] = []
      capabilitiesMap[capKey].push(tool.id)
    }
  }

  const sortedCaps = Object.create(null)
  for (const key of Object.keys(capabilitiesMap).sort()) {
    sortedCaps[key] = [...capabilitiesMap[key]].sort()
  }
  return sortedCaps
}

export function canonicalizeFeatured(featuredData) {
  if (
    !featuredData ||
    typeof featuredData !== "object" ||
    Array.isArray(featuredData)
  ) {
    return null
  }

  let normalizedCollections = []
  if (Array.isArray(featuredData.collections)) {
    normalizedCollections = featuredData.collections.filter(
      c => c && typeof c === "object"
    )
  } else if (
    featuredData.collections !== null &&
    typeof featuredData.collections === "object"
  ) {
    normalizedCollections = Object.entries(featuredData.collections)
      .filter(([, value]) => value && typeof value === "object")
      .map(([key, value]) => ({
        id: key,
        name: value.title || value.name || "",
        description: value.description || "",
        tools: Array.isArray(value.tools) ? value.tools : []
      }))
  }

  return {
    $schema: featuredData.$schema,
    featured: Array.isArray(featuredData.featured)
      ? [...featuredData.featured].filter(id => typeof id === "string").sort()
      : [],
    collections: normalizedCollections
      .map(c => ({
        id: typeof c.id === "string" ? c.id : "",
        name: typeof c.name === "string" ? c.name : "",
        description: typeof c.description === "string" ? c.description : "",
        tools: Array.isArray(c.tools)
          ? [...c.tools].filter(t => typeof t === "string").sort()
          : []
      }))
      .sort((a, b) => a.id.localeCompare(b.id))
  }
}

async function buildDerived() {
  console.log("🏗️  Building derived metadata...")

  try {
    // Ensure dist exists
    await mkdir(distDir, { recursive: true })

    // Read Source Data
    const registryPath = join(rootDir, "registry.json")
    const registryContent = await readFile(registryPath, "utf-8")
    const registry = JSON.parse(registryContent)

    // Read Curation Data (Optional)
    let featuredData = null
    try {
      const featuredContent = await readFile(
        join(curationDir, "featured.json"),
        "utf-8"
      )
      featuredData = JSON.parse(featuredContent)
    } catch {
      // ignore if missing
    }

    // Read Package Version
    const pkgPath = join(rootDir, "package.json")
    const pkgContent = await readFile(pkgPath, "utf-8")
    const pkg = JSON.parse(pkgContent)

    // Read Git SHA
    let commitSha = "unknown"
    try {
      commitSha = execSync("git rev-parse HEAD").toString().trim()
    } catch {
      // ignore
    }

    // 1. derived.meta.json
    console.log("   - Generating derived.meta.json")
    const metaStr = JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        registry_hash: createHash("sha256")
          .update(registryContent)
          .digest("hex"),
        schema_version: registry.schema_version,
        registry_version: pkg.version,
        tool_count: registry.tools.length,
        commit_sha: commitSha
      },
      null,
      2
    )
    await writeFile(join(distDir, "derived.meta.json"), metaStr)

    // 2. registry.index.json
    console.log("   - Generating registry.index.json")
    const tools = registry.tools || []

    // Bundle Membership Logic
    const bundlesDir = join(rootDir, "bundles")
    const bundleMap = new Map() // toolId -> Set(bundleNames)

    const bundleFiles = (await readdir(bundlesDir)).filter(
      f => f.endsWith(".json") && !f.includes("rules")
    )

    for (const file of bundleFiles) {
      const bundleName = file.replace(".json", "")
      try {
        const bundleContent = await readFile(join(bundlesDir, file), "utf-8")
        const bundle = JSON.parse(bundleContent)
        if (bundle.tools && Array.isArray(bundle.tools)) {
          bundle.tools.forEach(tid => {
            if (!bundleMap.has(tid)) bundleMap.set(tid, new Set())
            bundleMap.get(tid).add(bundleName)
          })
        }
      } catch (e) {
        console.warn(
          `    ⚠️ Warning: Failed to read bundle ${file}: ${e.message}`
        )
      }
    }

    const index = buildIndexEntries(tools, bundleMap)

    await writeFile(
      join(distDir, "registry.index.json"),
      JSON.stringify(index, null, 2)
    )

    // 3. capabilities.json
    console.log(
      "   - Generating capabilities.json (placeholder for future schema)"
    )
    const sortedCaps = buildCapabilitiesMap(tools)

    await writeFile(
      join(distDir, "capabilities.json"),
      JSON.stringify(sortedCaps, null, 2)
    )

    // 4. featured.json (Processed Copy)
    if (featuredData) {
      console.log("   - Generating featured.json")
      const canonFeatured = canonicalizeFeatured(featuredData)
      if (canonFeatured) {
        await writeFile(
          join(distDir, "featured.json"),
          JSON.stringify(canonFeatured, null, 2)
        )
      }
    }

    // 5. registry.llms.txt (AI-Native Context)
    console.log("   - Generating registry.llms.txt")
    let llmsTxt = `# MCP Tool Registry Context\n\n`
    llmsTxt += `This file provides context for LLMs to understand the tools available in the registry.\n`
    llmsTxt += `The registry contains ${index.length} tools for Model Context Protocol.\n\n`

    if (
      featuredData &&
      Array.isArray(featuredData.featured) &&
      featuredData.featured.length > 0
    ) {
      llmsTxt += `## Featured Tools\n`
      featuredData.featured.forEach(id => (llmsTxt += `- ${id}\n`))
      llmsTxt += `\n`
    }

    llmsTxt += `## Bundles\n`
    llmsTxt += `- core: Essential utilities (start here)\n`
    llmsTxt += `- agents: Autonomous agent frameworks\n`
    llmsTxt += `- ops: DevOps and infrastructure management\n`
    llmsTxt += `- evaluation: Benchmarking and testing tools\n\n`

    llmsTxt += `## Tool Index\n`
    index.forEach(tool => {
      const tags = (tool.tags || []).join(", ")
      llmsTxt += `- **${tool.id}**: ${tool.description} (Tags: ${tags})\n`
    })

    await writeFile(join(distDir, "registry.llms.txt"), llmsTxt)

    console.log("✅ Derived artifacts built successfully.")
  } catch (error) {
    console.error("❌ Error building derived metadata:", error)
    process.exit(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  buildDerived()
}
