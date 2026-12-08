#!/usr/bin/env node

/**
 * scripts/query.mjs
 *
 * A dependency-free CLI for searching the MCP Tool Registry.
 *
 * Usage:
 *   node scripts/query.mjs [--id <id>] [--tag <tag>] [--cap <cap>] [--bundle <bundle>] [--q <text>] [--json] [--explain]
 */

import { readFile } from "fs/promises"
import { join, dirname, resolve } from "path"
import { fileURLToPath } from "url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const rootDir = join(__dirname, "..")
const distDir = join(rootDir, "dist")
const indexPath = join(distDir, "registry.index.json")

// Simple arg parser
export function parseArgs(args) {
  const safeArgs = Array.isArray(args) ? args : []
  const options = {
    id: null,
    tag: null,
    cap: null,
    bundle: null,
    q: null,
    json: false,
    explain: false
  }

  for (let i = 0; i < safeArgs.length; i++) {
    const arg = safeArgs[i]
    if (arg === "--id" && i + 1 < safeArgs.length) options.id = safeArgs[++i]
    else if (arg === "--tag" && i + 1 < safeArgs.length)
      options.tag = safeArgs[++i]
    else if (arg === "--cap" && i + 1 < safeArgs.length)
      options.cap = safeArgs[++i]
    else if (arg === "--bundle" && i + 1 < safeArgs.length)
      options.bundle = safeArgs[++i]
    else if (arg === "--q" && i + 1 < safeArgs.length) options.q = safeArgs[++i]
    else if (arg === "--json") options.json = true
    else if (arg === "--explain") options.explain = true
  }
  return options
}

export function queryIndex(index, options = {}) {
  const safeIndex = Array.isArray(index) ? index : []
  let results = safeIndex
    .filter(item => item && typeof item === "object")
    .map(item => ({ ...item, score: 0, reasons: [] }))

  // 1. Filter by ID (Exact)
  if (typeof options.id === "string" && options.id) {
    results = results.filter(item => {
      const match = item.id === options.id
      if (match && options.explain) item.reasons.push(`ID match: ${item.id}`)
      return match
    })
  }

  // 2. Filter by Bundle
  if (typeof options.bundle === "string" && options.bundle) {
    results = results.filter(item => {
      const membership = Array.isArray(item.bundle_membership)
        ? item.bundle_membership
        : []
      const match = membership.includes(options.bundle)
      if (match && options.explain)
        item.reasons.push(`In bundle: ${options.bundle}`)
      return match
    })
  }

  // 3. Filter by Tag
  if (typeof options.tag === "string" && options.tag) {
    results = results.filter(item => {
      const tags = Array.isArray(item.tags) ? item.tags : []
      const match = tags.includes(options.tag)
      if (match && options.explain) item.reasons.push(`Has tag: ${options.tag}`)
      return match
    })
  }

  // 4. Filter by Capability
  if (typeof options.cap === "string" && options.cap) {
    results = results.filter(item => {
      const caps = Array.isArray(item.capabilities) ? item.capabilities : []
      const match = caps.includes(options.cap)
      if (match && options.explain)
        item.reasons.push(`Has capability: ${options.cap}`)
      return match
    })
  }

  // 5. Keyword Search (Ranking)
  if (typeof options.q === "string" && options.q) {
    const query = options.q.toLowerCase()

    results = results.filter(item => {
      let score = 0
      const reasons = []
      const itemId = typeof item.id === "string" ? item.id : ""
      const itemName = typeof item.name === "string" ? item.name : ""
      const itemDesc =
        typeof item.description === "string" ? item.description : ""
      const itemKeywords = Array.isArray(item.keywords)
        ? item.keywords.filter(k => typeof k === "string")
        : []

      // Exact ID match
      if (itemId === query) {
        score += 100
        reasons.push(`Exact ID match`)
      }

      // Exact Keyword match
      if (itemKeywords.includes(query)) {
        score += 50
        reasons.push(`Exact keyword match`)
      }

      // Prefix match on Name/ID
      if (
        itemId.startsWith(query) ||
        itemName.toLowerCase().startsWith(query)
      ) {
        score += 30
        reasons.push(`Prefix match`)
      }

      // Substring match
      if (itemDesc && itemDesc.toLowerCase().includes(query)) {
        score += 10
        reasons.push(`Description substring match`)
      }

      // Keyword match
      const keywordMatches = itemKeywords.filter(k => k.includes(query))
      if (keywordMatches.length > 0) {
        score += 5 * keywordMatches.length
        reasons.push(`Keyword match (${keywordMatches.length})`)
      }

      if (score > 0) {
        item.score += score
        if (options.explain) item.reasons.push(...reasons)
        return true
      }
      return false
    })

    // Deterministic sort by score descending, then ID ascending
    results.sort(
      (a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id))
    )
  }

  return results
}

async function main() {
  const options = parseArgs(process.argv.slice(2))

  try {
    const indexContent = await readFile(indexPath, "utf-8")
    const index = JSON.parse(indexContent)
    const results = queryIndex(index, options)

    // Output
    if (options.json) {
      // Clean output for JSON
      const output = results.map(r => {
        const { score, reasons, ...data } = r
        if (options.explain)
          return { ...data, _score: score, _reasons: reasons }
        return data
      })
      console.log(JSON.stringify(output, null, 2))
    } else {
      console.log(`🔍 Found ${results.length} tools`)
      console.log("---")
      results.forEach(item => {
        console.log(`🛠️  ${item.name} (${item.id})`)
        console.log(`   ${item.description}`)
        if (item.tags && item.tags.length)
          console.log(`   Tags: ${item.tags.join(", ")}`)
        if (item.bundle_membership && item.bundle_membership.length)
          console.log(`   Bundles: ${item.bundle_membership.join(", ")}`)
        if (options.explain && item.reasons.length) {
          console.log(`   Why: ${item.reasons.join(", ")}`)
        }
        console.log("")
      })
    }
  } catch (error) {
    console.error("❌ Error executing query:", error.message)
    process.exit(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  main()
}
