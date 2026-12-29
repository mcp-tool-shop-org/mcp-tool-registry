import { readFile } from "fs/promises"
import { join, dirname, resolve } from "path"
import { fileURLToPath } from "url"
import Ajv from "ajv/dist/2020.js"
import addFormats from "ajv-formats"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const rootDir = join(__dirname, "..")

const registryValidatorCache = new WeakMap()
const featuredValidatorCache = new WeakMap()

function createRegistryAjv() {
  const ajv = new Ajv({ strict: false, allErrors: true })
  addFormats(ajv)
  return ajv
}

function createFeaturedAjv() {
  return new Ajv({ strict: false })
}

function getCompiledValidator(schema, cache, createAjv) {
  if (typeof schema !== "object" || schema === null) {
    return createAjv().compile(schema)
  }
  let validate = cache.get(schema)
  if (!validate) {
    validate = createAjv().compile(schema)
    cache.set(schema, validate)
  }
  return validate
}

export function validateRegistryData(registry, schema, options = {}) {
  const { featured = null, featuredSchema = null, bundles = [] } = options
  const errors = []

  const validateSchema = getCompiledValidator(
    schema,
    registryValidatorCache,
    createRegistryAjv
  )
  if (!validateSchema(registry)) {
    return {
      valid: false,
      schemaErrors: [...(validateSchema.errors || [])],
      invariantErrors: []
    }
  }

  if (featured !== null && featuredSchema !== null) {
    const validateFeatured = getCompiledValidator(
      featuredSchema,
      featuredValidatorCache,
      createFeaturedAjv
    )
    if (!validateFeatured(featured)) {
      return {
        valid: false,
        schemaErrors: [...(validateFeatured.errors || [])],
        invariantErrors: []
      }
    }
  }

  const tools = Array.isArray(registry?.tools) ? registry.tools : []
  const toolIds = new Set()

  for (const tool of tools) {
    if (toolIds.has(tool.id)) {
      errors.push(`Duplicate tool ID found: "${tool.id}"`)
    }
    toolIds.add(tool.id)

    if (tool.repo && !tool.repo.startsWith("https://")) {
      errors.push(`Tool "${tool.id}" repo URL must be HTTPS: ${tool.repo}`)
    }
    if (
      tool.install &&
      tool.install.url &&
      !tool.install.url.startsWith("https://")
    ) {
      errors.push(
        `Tool "${tool.id}" install URL must be HTTPS: ${tool.install.url}`
      )
    }
  }

  for (const { key, bundle } of bundles) {
    if (bundle && Array.isArray(bundle.tools)) {
      for (const refId of bundle.tools) {
        if (!toolIds.has(refId)) {
          errors.push(`Bundle "${key}" references unknown tool ID: "${refId}"`)
        }
      }
    }
  }

  if (featured && typeof featured === "object") {
    if (Array.isArray(featured.featured)) {
      for (const id of featured.featured) {
        if (!toolIds.has(id)) {
          errors.push(`Featured ID invariant failed: Unknown tool ID "${id}".`)
        }
      }
    }
    if (
      featured.collections &&
      typeof featured.collections === "object" &&
      !Array.isArray(featured.collections)
    ) {
      for (const [name, config] of Object.entries(featured.collections)) {
        if (config && Array.isArray(config.tools)) {
          for (const id of config.tools) {
            if (!toolIds.has(id)) {
              errors.push(
                `Collection "${name}" invariant failed: Unknown tool ID "${id}".`
              )
            }
          }
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    schemaErrors: [],
    invariantErrors: errors
  }
}

async function validate() {
  console.log("Validating registry.json against schema/registry.schema.json...")
  try {
    const schemaPath = join(rootDir, "schema", "registry.schema.json")
    const registryPath = join(rootDir, "registry.json")

    const schema = JSON.parse(await readFile(schemaPath, "utf-8"))
    const registry = JSON.parse(await readFile(registryPath, "utf-8"))

    // Load optional featured curation
    let featured = null
    let featuredSchema = null
    console.log("\nValidating curation/featured.json...")
    try {
      featured = JSON.parse(
        await readFile(join(rootDir, "curation", "featured.json"), "utf-8")
      )
      featuredSchema = JSON.parse(
        await readFile(join(rootDir, "schema", "featured.schema.json"), "utf-8")
      )
    } catch (err) {
      if (err.code === "ENOENT") {
        console.log("ℹ️ No curation/featured.json found, skipping.")
      } else {
        throw err
      }
    }

    // Load bundles declared in package.json exports
    const pkgPath = join(rootDir, "package.json")
    const pkg = JSON.parse(await readFile(pkgPath, "utf-8"))
    const bundles = []
    let readErrors = 0

    for (const [key, relativePath] of Object.entries(pkg.exports)) {
      if (key.startsWith("./bundles/") && typeof relativePath === "string") {
        const bundlePath = join(rootDir, relativePath)
        try {
          const bundle = JSON.parse(await readFile(bundlePath, "utf-8"))
          bundles.push({ key, bundle })
        } catch (err) {
          console.error(`❌ Could not read/parse bundle ${key}:`, err.message)
          readErrors++
        }
      }
    }

    const result = validateRegistryData(registry, schema, {
      featured,
      featuredSchema,
      bundles
    })

    if (result.schemaErrors.length > 0) {
      console.error("❌ Schema validation failed:")
      console.error(JSON.stringify(result.schemaErrors, null, 2))
      process.exit(1)
    }
    console.log("✅ Registry is valid.")

    console.log("\nChecking logic invariants...")
    console.log("Checking bundle integrity...")
    for (const err of result.invariantErrors) {
      console.error(`❌ Invariant failed: ${err}`)
    }

    const totalInvariantErrors = result.invariantErrors.length + readErrors
    if (totalInvariantErrors > 0) {
      console.error(`❌ ${totalInvariantErrors} invariant checks failed.`)
      process.exit(1)
    }
    console.log(
      "✅ Invariants verified (Unique IDs, HTTPS, Bundle References)."
    )

    console.log("Checking bundle exports...")
    for (const [key, relativePath] of Object.entries(pkg.exports)) {
      if (typeof relativePath === "string") {
        const fullPath = join(rootDir, relativePath)
        try {
          await readFile(fullPath)
        } catch {
          console.error(
            `❌ Export validation failed: ${key} -> ${relativePath} (File not found)`
          )
          process.exit(1)
        }
      }
    }
    console.log("✅ Bundle exports verified.")
  } catch (error) {
    console.error("❌ Fatal error during validation:", error)
    process.exit(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  validate()
}
