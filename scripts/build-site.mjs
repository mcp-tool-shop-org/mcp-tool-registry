import { cp, copyFile, mkdir } from "fs/promises"
import { join, dirname } from "path"
import { fileURLToPath } from "url"

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = join(__dirname, "..")
const siteSrc = join(rootDir, "site")
const distSrc = join(rootDir, "dist")
const siteOut = join(rootDir, "_site")

async function buildSite() {
  console.log("🏗️  Building Static Site...")

  try {
    await mkdir(siteOut, { recursive: true })

    // 1. Copy Site Scaffold
    await cp(siteSrc, siteOut, { recursive: true })

    // 2. Prepare Data Directory
    // Copy everything from dist to _site/dist
    await cp(distSrc, join(siteOut, "dist"), { recursive: true })

    // 3. Copy Logo
    try {
      await copyFile(
        join(rootDir, "logo.png"),
        join(siteOut, "mcp-tool-registry_logo.png")
      )
    } catch {
      console.warn("⚠️  Logo not found, skipping copy.")
    }

    // 4. Copy LLMs.txt (AI-Native Context)
    // We copy the canonical version from dist/registry.llms.txt to output as LLMs.txt
    // This ensures consistency between the packaged artifact and the site file.
    console.log("🤖 Copying LLMs.txt...")

    try {
      await copyFile(
        join(distSrc, "registry.llms.txt"),
        join(siteOut, "LLMs.txt")
      )
      console.log("   ✅ Wrote LLMs.txt")
    } catch {
      console.warn("⚠️  registry.llms.txt not found in dist/, skipping copy.")
    }

    console.log("✅ Site build complete in _site/")
  } catch (error) {
    console.error("❌ Error building site:", error)
    process.exit(1)
  }
}

buildSite()
