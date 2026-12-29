// tests/registry-integrity.test.mjs
// Structured tests for registry data integrity using node:test
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { validateRegistryData } from "../scripts/validate.mjs"

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = join(__dirname, "..")

const registry = JSON.parse(
  readFileSync(join(rootDir, "registry.json"), "utf-8")
)
const pkg = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf-8"))
const tools = registry.tools || []

describe("registry.json structure", () => {
  it("has required top-level fields", () => {
    assert.ok(registry.schema_version, "schema_version required")
    assert.ok(Array.isArray(registry.tools), "tools must be an array")
  })

  it("has at least one tool", () => {
    assert.ok(tools.length > 0, "registry must contain tools")
  })

  it("schema_version is a valid semver-like string", () => {
    assert.match(registry.schema_version, /^\d+\.\d+/)
  })
})

describe("tool entries", () => {
  it("all tools have required fields", () => {
    for (const tool of tools) {
      assert.ok(tool.id, `tool missing id`)
      assert.ok(tool.name, `${tool.id} missing name`)
      assert.ok(tool.description, `${tool.id} missing description`)
      assert.ok(tool.repo, `${tool.id} missing repo`)
      assert.ok(tool.install, `${tool.id} missing install`)
      assert.ok(Array.isArray(tool.tags), `${tool.id} missing tags array`)
    }
  })

  it("all tool IDs are unique", () => {
    const ids = tools.map(t => t.id)
    const unique = new Set(ids)
    assert.equal(ids.length, unique.size, "duplicate IDs found")
  })

  it("all tool IDs are lower-kebab-case", () => {
    const idRegex = /^[a-z0-9]+(-[a-z0-9]+)*$/
    for (const tool of tools) {
      assert.ok(
        idRegex.test(tool.id),
        `${tool.id} is not valid lower-kebab-case`
      )
    }
  })

  it("all repo URLs use HTTPS", () => {
    for (const tool of tools) {
      assert.ok(
        tool.repo.startsWith("https://"),
        `${tool.id} repo not HTTPS: ${tool.repo}`
      )
    }
  })

  it("all install URLs use HTTPS", () => {
    for (const tool of tools) {
      if (tool.install && tool.install.url) {
        assert.ok(
          tool.install.url.startsWith("https://"),
          `${tool.id} install URL not HTTPS`
        )
      }
    }
  })

  it("descriptions are at least 10 characters", () => {
    for (const tool of tools) {
      assert.ok(
        tool.description.length >= 10,
        `${tool.id} description too short (${tool.description.length} chars)`
      )
    }
  })

  it("no descriptions contain TODO", () => {
    for (const tool of tools) {
      assert.ok(
        !tool.description.toUpperCase().includes("TODO"),
        `${tool.id} description contains TODO`
      )
    }
  })

  it("tags are lowercase kebab-case", () => {
    for (const tool of tools) {
      for (const tag of tool.tags) {
        assert.ok(/^[a-z0-9-]+$/.test(tag), `${tool.id} tag "${tag}" invalid`)
      }
    }
  })

  it("deprecated tools have required deprecation fields", () => {
    for (const tool of tools) {
      if (tool.deprecated === true) {
        assert.ok(
          tool.deprecation_reason,
          `${tool.id} deprecated without reason`
        )
      }
    }
  })
})

describe("bundle integrity", () => {
  it("all bundle exports reference existing files", () => {
    for (const [key, relativePath] of Object.entries(pkg.exports)) {
      if (typeof relativePath === "string") {
        const fullPath = join(rootDir, relativePath)
        assert.doesNotThrow(
          () => readFileSync(fullPath),
          `export ${key} -> ${relativePath} not found`
        )
      }
    }
  })

  it("all bundle tool references exist in registry", () => {
    const toolIds = new Set(tools.map(t => t.id))
    for (const [key, relativePath] of Object.entries(pkg.exports)) {
      if (key.startsWith("./bundles/") && typeof relativePath === "string") {
        const bundle = JSON.parse(
          readFileSync(join(rootDir, relativePath), "utf-8")
        )
        if (Array.isArray(bundle.tools)) {
          for (const refId of bundle.tools) {
            assert.ok(
              toolIds.has(refId),
              `bundle ${key} references unknown tool: ${refId}`
            )
          }
        }
      }
    }
  })
})

describe("version alignment", () => {
  it("package.json version is semver", () => {
    assert.match(pkg.version, /^\d+\.\d+\.\d+/)
  })

  it("CHANGELOG mentions current version", () => {
    const changelog = readFileSync(join(rootDir, "CHANGELOG.md"), "utf-8")
    assert.ok(
      changelog.includes(`[${pkg.version}]`),
      `CHANGELOG missing entry for v${pkg.version}`
    )
  })
})

describe("validateRegistryData caching", () => {
  const registrySchema = JSON.parse(
    readFileSync(join(rootDir, "schema", "registry.schema.json"), "utf-8")
  )
  const featuredSchema = JSON.parse(
    readFileSync(join(rootDir, "schema", "featured.schema.json"), "utf-8")
  )
  const featured = JSON.parse(
    readFileSync(join(rootDir, "curation", "featured.json"), "utf-8")
  )

  it("returns identical results across repeated calls with the same schemas", () => {
    const validFirst = validateRegistryData(registry, registrySchema, {
      featured,
      featuredSchema
    })
    const validSecond = validateRegistryData(registry, registrySchema, {
      featured,
      featuredSchema
    })
    assert.deepEqual(validFirst, {
      valid: true,
      schemaErrors: [],
      invariantErrors: []
    })
    assert.deepEqual(validSecond, validFirst)

    const invalidRegistry = { schema_version: "1.0.0" }
    const invalidFirst = validateRegistryData(invalidRegistry, registrySchema)
    const invalidSecond = validateRegistryData(invalidRegistry, registrySchema)
    assert.equal(invalidFirst.valid, false)
    assert.deepEqual(invalidSecond, invalidFirst)

    const invalidFeatured = { featured: "not-an-array" }
    const featFirst = validateRegistryData(registry, registrySchema, {
      featured: invalidFeatured,
      featuredSchema
    })
    const featSecond = validateRegistryData(registry, registrySchema, {
      featured: invalidFeatured,
      featuredSchema
    })
    assert.equal(featFirst.valid, false)
    assert.deepEqual(featSecond, featFirst)
  })

  it("returns a shallow copy of schemaErrors so caller mutation cannot corrupt cache", () => {
    const invalidRegistry = { schema_version: "1.0.0" }
    const first = validateRegistryData(invalidRegistry, registrySchema)
    const expectedLength = first.schemaErrors.length
    assert.ok(expectedLength > 0)
    first.schemaErrors.push({ keyword: "mutated" })

    const second = validateRegistryData(invalidRegistry, registrySchema)
    assert.equal(second.schemaErrors.length, expectedLength)
    assert.ok(!second.schemaErrors.some(e => e.keyword === "mutated"))

    const invalidFeatured = { featured: 123 }
    const featFirst = validateRegistryData(registry, registrySchema, {
      featured: invalidFeatured,
      featuredSchema
    })
    const expectedFeatLength = featFirst.schemaErrors.length
    assert.ok(expectedFeatLength > 0)
    featFirst.schemaErrors.push({ keyword: "mutated-featured" })

    const featSecond = validateRegistryData(registry, registrySchema, {
      featured: invalidFeatured,
      featuredSchema
    })
    assert.equal(featSecond.schemaErrors.length, expectedFeatLength)
    assert.ok(
      !featSecond.schemaErrors.some(e => e.keyword === "mutated-featured")
    )
  })

  it("compiles distinct schema objects independently without $id collisions", () => {
    const sharedId = "https://example.com/shared-test-schema.json"
    const schemaA = {
      $id: sharedId,
      type: "object",
      required: ["alpha"],
      properties: { alpha: { type: "string" } }
    }
    const schemaB = {
      $id: sharedId,
      type: "object",
      required: ["beta"],
      properties: { beta: { type: "number" } }
    }

    assert.equal(validateRegistryData({ alpha: "ok" }, schemaA).valid, true)
    assert.equal(validateRegistryData({ beta: 42 }, schemaA).valid, false)
    assert.equal(validateRegistryData({ beta: 42 }, schemaB).valid, true)
    assert.equal(validateRegistryData({ alpha: "ok" }, schemaB).valid, false)
    // Verify schemaA cache entry remains intact
    assert.equal(validateRegistryData({ alpha: "ok" }, schemaA).valid, true)
  })

  it("supports boolean JSON schemas without throwing WeakMap errors", () => {
    assert.deepEqual(validateRegistryData(registry, true), {
      valid: true,
      schemaErrors: [],
      invariantErrors: []
    })
    const rejected = validateRegistryData(registry, false)
    assert.equal(rejected.valid, false)
    assert.ok(rejected.schemaErrors.length > 0)

    assert.deepEqual(
      validateRegistryData(registry, true, { featured, featuredSchema: true }),
      { valid: true, schemaErrors: [], invariantErrors: [] }
    )
    const rejectedFeatured = validateRegistryData(registry, true, {
      featured,
      featuredSchema: false
    })
    assert.equal(rejectedFeatured.valid, false)
    assert.ok(rejectedFeatured.schemaErrors.length > 0)
  })
})
