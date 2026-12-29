// tests/fuzz.property.test.js
// Property-based fuzz tests for MCP Tool Registry scripts using fast-check
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import fc from "fast-check"

import { validateRegistryData } from "../scripts/validate.mjs"
import {
  checkToolPolicy,
  checkRegistryPolicy
} from "../scripts/policy-check.mjs"
import {
  tokenize,
  buildIndexEntries,
  buildCapabilitiesMap,
  canonicalizeFeatured
} from "../scripts/build-derived.mjs"
import {
  computeHealthReport,
  evaluateSloGates
} from "../scripts/health-report.mjs"
import { parseArgs, queryIndex } from "../scripts/query.mjs"
import {
  normalizeSubmission,
  applySubmission
} from "../scripts/patch-registry.mjs"
import { evaluateBundleRules } from "../scripts/build-bundles.mjs"

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = join(__dirname, "..")
const registrySchema = JSON.parse(
  readFileSync(join(rootDir, "schema", "registry.schema.json"), "utf-8")
)

const PROTO_KEYS = [
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty"
]

const kebabSegmentArb = fc.stringMatching(/^[a-z0-9]{1,8}$/)
const kebabIdArb = fc
  .array(kebabSegmentArb, { minLength: 1, maxLength: 3 })
  .map(parts => parts.join("-"))

const validTagArb = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,12}$/)

const validDescriptionArb = fc
  .stringMatching(/^[A-Za-z0-9 ,._-]{15,80}$/)
  .filter(s => !s.toUpperCase().includes("TODO") && s.trim().length >= 15)

const validToolArb = fc.record({
  id: kebabIdArb,
  name: fc
    .stringMatching(/^[A-Za-z0-9 _-]{2,40}$/)
    .filter(s => s.trim().length > 0),
  description: validDescriptionArb,
  repo: kebabIdArb.map(id => `https://github.com/mcp-tool-shop-org/${id}`),
  install: kebabIdArb.map(id => ({
    type: "git",
    url: `https://github.com/mcp-tool-shop-org/${id}.git`,
    default_ref: "main"
  })),
  tags: fc.array(validTagArb, { minLength: 1, maxLength: 5 })
})

const protoOrStringArb = fc.oneof(
  fc.constantFrom(...PROTO_KEYS),
  fc.string({ maxLength: 32 })
)

describe("property fuzz: policy-check", () => {
  it("never crashes on arbitrary JSON values and rejects non-string IDs", () => {
    fc.assert(
      fc.property(fc.anything(), value => {
        const violations = checkToolPolicy(value)
        assert.ok(Array.isArray(violations))
        if (
          !value ||
          typeof value !== "object" ||
          typeof value.id !== "string"
        ) {
          assert.ok(
            violations.length > 0,
            "non-object or non-string id must fail policy"
          )
        }
      }),
      { numRuns: 250 }
    )
  })

  it("explicitly rejects undefined/null IDs instead of regex-coercing them", () => {
    for (const badId of [undefined, null, 123, {}, []]) {
      const violations = checkToolPolicy({
        id: badId,
        name: "Test Tool",
        description: "A valid long enough description for testing.",
        repo: "https://github.com/mcp-tool-shop-org/test",
        tags: ["core"]
      })
      assert.ok(
        violations.some(v => v.includes("lower-kebab-case")),
        `Expected ID violation for ${String(badId)}`
      )
    }
  })

  it("accepts all well-formed tool entries with zero violations", () => {
    fc.assert(
      fc.property(validToolArb, tool => {
        const violations = checkToolPolicy(tool)
        assert.deepEqual(violations, [])
      }),
      { numRuns: 150 }
    )
  })

  it("rejects non-HTTPS repo URLs and TODO descriptions", () => {
    fc.assert(
      fc.property(
        validToolArb,
        fc.constantFrom(
          "http://example.com/a",
          "ftp://example.com/a",
          "javascript:alert(1)",
          ""
        ),
        (tool, badRepo) => {
          const violations = checkToolPolicy({ ...tool, repo: badRepo })
          assert.ok(violations.some(v => v.includes("HTTPS")))
        }
      ),
      { numRuns: 100 }
    )

    fc.assert(
      fc.property(validToolArb, tool => {
        const violations = checkToolPolicy({
          ...tool,
          description: `${tool.description} todo fix later`
        })
        assert.ok(violations.some(v => v.includes("TODO")))
      }),
      { numRuns: 100 }
    )
  })

  it("handles arbitrary registry payloads without crashing", () => {
    fc.assert(
      fc.property(fc.anything(), payload => {
        const violations = checkRegistryPolicy(payload)
        assert.ok(Array.isArray(violations))
      }),
      { numRuns: 150 }
    )
  })
})

describe("property fuzz: schema and invariant validation", () => {
  it("validates generated unique registries cleanly", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(validToolArb, {
          minLength: 0,
          maxLength: 8,
          selector: t => t.id
        }),
        tools => {
          const registry = { schema_version: "1.0.0", tools }
          const result = validateRegistryData(registry, registrySchema)
          assert.equal(result.valid, true)
          assert.deepEqual(result.schemaErrors, [])
          assert.deepEqual(result.invariantErrors, [])
        }
      ),
      { numRuns: 100 }
    )
  })

  it("catches duplicate IDs and unknown bundle references", () => {
    fc.assert(
      fc.property(validToolArb, kebabIdArb, (tool, unknownId) => {
        const dupRegistry = { schema_version: "1.0.0", tools: [tool, tool] }
        const dupResult = validateRegistryData(dupRegistry, registrySchema)
        assert.equal(dupResult.valid, false)
        assert.ok(
          dupResult.invariantErrors.some(e => e.includes("Duplicate tool ID"))
        )

        if (unknownId !== tool.id) {
          const refResult = validateRegistryData(
            { schema_version: "1.0.0", tools: [tool] },
            registrySchema,
            {
              bundles: [
                { key: "./bundles/core.json", bundle: { tools: [unknownId] } }
              ]
            }
          )
          assert.equal(refResult.valid, false)
          assert.ok(
            refResult.invariantErrors.some(e => e.includes("unknown tool ID"))
          )
        }
      }),
      { numRuns: 100 }
    )
  })

  it("never throws on arbitrary JSON structures", () => {
    fc.assert(
      fc.property(fc.jsonValue(), payload => {
        const result = validateRegistryData(payload, registrySchema)
        assert.equal(typeof result.valid, "boolean")
      }),
      { numRuns: 150 }
    )
  })
})

describe("property fuzz: build-derived and prototype safety", () => {
  it("tokenize returns sorted lowercase tokens with length > 2", () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.anything()), input => {
        const tokens = tokenize(input)
        assert.ok(Array.isArray(tokens))
        for (let i = 0; i < tokens.length; i++) {
          assert.ok(tokens[i].length > 2)
          assert.equal(tokens[i], tokens[i].toLowerCase())
          if (i > 0) assert.ok(tokens[i - 1] <= tokens[i])
        }
      }),
      { numRuns: 200 }
    )
  })

  it("buildCapabilitiesMap is immune to prototype-key collisions", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: kebabIdArb,
            capabilities: fc.array(protoOrStringArb, { maxLength: 6 })
          }),
          { maxLength: 10 }
        ),
        tools => {
          const caps = buildCapabilitiesMap(tools)
          assert.equal(Object.getPrototypeOf(caps), null)
          for (const key of Object.keys(caps)) {
            assert.ok(Array.isArray(caps[key]))
            const sorted = [...caps[key]].sort()
            assert.deepEqual(caps[key], sorted)
          }
          assert.equal({}.polluted, undefined)
        }
      ),
      { numRuns: 200 }
    )
  })

  it("buildIndexEntries is non-mutating and deterministically sorted", () => {
    fc.assert(
      fc.property(fc.array(validToolArb, { maxLength: 10 }), tools => {
        const snapshot = JSON.stringify(tools)
        const entries = buildIndexEntries(tools)
        assert.equal(
          JSON.stringify(tools),
          snapshot,
          "must not mutate input tools"
        )
        assert.equal(entries.length, tools.length)
        for (let i = 1; i < entries.length; i++) {
          assert.ok(entries[i - 1].id.localeCompare(entries[i].id) <= 0)
        }
      }),
      { numRuns: 120 }
    )
  })

  it("canonicalizeFeatured handles null/object/array collections without throwing", () => {
    fc.assert(
      fc.property(fc.anything(), value => {
        const res = canonicalizeFeatured(value)
        if (res !== null) {
          assert.ok(Array.isArray(res.featured))
          assert.ok(Array.isArray(res.collections))
        }
      }),
      { numRuns: 200 }
    )
  })
})

describe("property fuzz: health-report prototype safety and SLO math", () => {
  it("counts prototype-named tags and ecosystems as finite numbers without NaN", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: kebabIdArb,
            description: fc.oneof(
              fc.string({ maxLength: 40 }),
              fc.constant(undefined)
            ),
            repo: fc.oneof(
              fc.string({ maxLength: 40 }),
              fc.constant(undefined)
            ),
            tags: fc.array(protoOrStringArb, { maxLength: 5 }),
            ecosystem: fc.oneof(protoOrStringArb, fc.constant(undefined)),
            deprecated: fc.boolean()
          }),
          { maxLength: 12 }
        ),
        tools => {
          const report = computeHealthReport(
            { tools },
            JSON.stringify({ tools }),
            { core: { count: 1, size_bytes: 64 } }
          )
          assert.equal(Object.getPrototypeOf(report.stats.tags), null)
          assert.equal(Object.getPrototypeOf(report.stats.ecosystems), null)
          for (const count of Object.values(report.stats.tags)) {
            assert.equal(typeof count, "number")
            assert.ok(Number.isFinite(count) && count > 0)
          }
          for (const count of Object.values(report.stats.ecosystems)) {
            assert.equal(typeof count, "number")
            assert.ok(Number.isFinite(count) && count > 0)
          }
          const slo = evaluateSloGates(report)
          assert.ok(Array.isArray(slo.errors))
          assert.ok(Array.isArray(slo.warnings))
          for (const msg of [...slo.errors, ...slo.warnings]) {
            assert.ok(!msg.includes("NaN"), `SLO message contained NaN: ${msg}`)
          }
        }
      ),
      { numRuns: 200 }
    )
  })
})

describe("property fuzz: query CLI parser and ranking", () => {
  it("parseArgs never crashes on arbitrary argv sequences", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.constantFrom(
              "--id",
              "--tag",
              "--cap",
              "--bundle",
              "--q",
              "--json",
              "--explain"
            ),
            fc.string({ maxLength: 24 })
          ),
          { maxLength: 20 }
        ),
        argv => {
          const opts = parseArgs(argv)
          assert.equal(typeof opts.json, "boolean")
          assert.equal(typeof opts.explain, "boolean")
        }
      ),
      { numRuns: 200 }
    )
  })

  it("queryIndex is deterministic and returns descending scores", () => {
    fc.assert(
      fc.property(
        fc.array(validToolArb, { maxLength: 10 }),
        fc.string({ maxLength: 20 }),
        fc.boolean(),
        (tools, q, explain) => {
          const index = buildIndexEntries(tools)
          const run1 = queryIndex(index, { q, explain })
          const run2 = queryIndex(index, { q, explain })
          assert.deepEqual(run1, run2)
          for (let i = 1; i < run1.length; i++) {
            assert.ok(run1[i - 1].score >= run1[i].score)
          }
        }
      ),
      { numRuns: 150 }
    )
  })
})

describe("property fuzz: patch-registry and bundle rules", () => {
  it("normalizeSubmission rejects malformed payloads with Error (never TypeError)", () => {
    fc.assert(
      fc.property(fc.anything(), payload => {
        try {
          const tool = normalizeSubmission(payload)
          assert.match(tool.id, /^[a-z0-9]+(-[a-z0-9]+)*$/)
          assert.ok(tool.repo.startsWith("https://"))
          assert.ok(Array.isArray(tool.tags))
          assert.ok(
            tool.install &&
              typeof tool.install === "object" &&
              !Array.isArray(tool.install)
          )
        } catch (err) {
          assert.ok(err instanceof Error)
          assert.notEqual(
            err.name,
            "TypeError",
            `Unexpected TypeError: ${err.message}`
          )
        }
      }),
      { numRuns: 250 }
    )
  })

  it("applySubmission is idempotent and keeps registry sorted by id", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(validToolArb, { maxLength: 8, selector: t => t.id }),
        validToolArb,
        (tools, sub) => {
          const base = { schema_version: "1.0.0", tools }
          const once = applySubmission(base, sub)
          const twice = applySubmission(once, sub)
          assert.deepEqual(twice, once)
          for (let i = 1; i < once.tools.length; i++) {
            assert.ok(once.tools[i - 1].id.localeCompare(once.tools[i].id) <= 0)
          }
        }
      ),
      { numRuns: 120 }
    )
  })

  it("evaluateBundleRules outputs sorted unique subsets respecting exclusions", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.record({
            id: kebabIdArb,
            tags: fc.array(validTagArb, { maxLength: 4 }),
            deprecated: fc.boolean()
          }),
          { maxLength: 10, selector: t => t.id }
        ),
        fc.array(validTagArb, { maxLength: 3 }),
        fc.constantFrom("OR", "AND"),
        fc.boolean(),
        (tools, ruleTags, operator, excludeDeprecated) => {
          const toolIdSet = new Set(tools.map(t => t.id))
          const deprecatedSet = new Set(
            tools.filter(t => t.deprecated).map(t => t.id)
          )
          const excludeIds = tools.slice(0, 1).map(t => t.id)

          const { bundle } = evaluateBundleRules(
            tools,
            {
              name: "fuzz-bundle",
              rules: [{ tags: ruleTags, operator }],
              exclude: { ids: excludeIds, deprecated: excludeDeprecated }
            },
            "fallback"
          )

          const sorted = [...new Set(bundle.tools)].sort()
          assert.deepEqual(bundle.tools, sorted)
          for (const id of bundle.tools) {
            assert.ok(toolIdSet.has(id))
            assert.ok(!excludeIds.includes(id))
            if (excludeDeprecated) assert.ok(!deprecatedSet.has(id))
          }
        }
      ),
      { numRuns: 150 }
    )
  })

  it("evaluateBundleRules matches a linear reference matcher across edge cases", () => {
    function linearEvaluateBundleRules(tools, ruleSet, fallbackId = "") {
      const safeTools = Array.isArray(tools)
        ? tools.filter(
            t => t && typeof t === "object" && typeof t.id === "string"
          )
        : []
      const toolMap = new Map()
      for (const t of safeTools) toolMap.set(t.id, t)

      const includedTools = new Set()
      const warnings = []

      if (ruleSet && Array.isArray(ruleSet.rules)) {
        for (const rule of ruleSet.rules) {
          if (!rule || typeof rule !== "object") continue
          if (Array.isArray(rule.ids)) {
            for (const id of rule.ids) {
              if (toolMap.has(id)) includedTools.add(id)
              else
                warnings.push(`Rule references unknown tool ID "${String(id)}"`)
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

      return {
        bundle: {
          id: (ruleSet && ruleSet.name) || fallbackId,
          description: (ruleSet && ruleSet.description) || "",
          tools: Array.from(includedTools).sort()
        },
        warnings
      }
    }

    const edgeTagArb = fc.oneof(
      fc.constantFrom("alpha", "beta", "gamma", "unknown-tag", ...PROTO_KEYS),
      validTagArb
    )
    const maybeTagsArb = fc.oneof(
      fc.array(edgeTagArb, { maxLength: 5 }),
      fc.constant(undefined),
      fc.constant(null),
      fc.constant("not-an-array"),
      fc.constant(42)
    )
    const ruleArb = fc.record({
      ids: fc.oneof(
        fc.array(fc.oneof(kebabIdArb, fc.constant("missing-id")), {
          maxLength: 3
        }),
        fc.constant(undefined)
      ),
      tags: fc.oneof(
        fc.constant([]),
        fc
          .array(edgeTagArb, { maxLength: 5 })
          .chain(tags =>
            fc.constantFrom(tags, [...tags, ...(tags[0] ? [tags[0]] : [])])
          ),
        fc.constant(undefined)
      ),
      operator: fc.constantFrom("OR", "AND", undefined, "", "CUSTOM")
    })

    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.record({
            id: kebabIdArb,
            tags: maybeTagsArb,
            deprecated: fc.boolean()
          }),
          { maxLength: 20, selector: t => t.id }
        ),
        fc.array(ruleArb, { maxLength: 6 }),
        fc.boolean(),
        (tools, rules, excludeDeprecated) => {
          const excludeIds = tools
            .filter((_, idx) => idx % 3 === 0)
            .map(t => t.id)
          const ruleSet = {
            name: "equiv-bundle",
            description: "Equivalence test",
            rules,
            exclude: { ids: excludeIds, deprecated: excludeDeprecated }
          }
          const actual = evaluateBundleRules(tools, ruleSet, "fallback")
          const expected = linearEvaluateBundleRules(tools, ruleSet, "fallback")
          assert.deepEqual(actual, expected)
        }
      ),
      { numRuns: 250 }
    )
  })
})
