// tests/starlight-contrast.test.mjs
// Verifies Starlight dark/light theme scoping and WCAG 2.2 contrast ratios
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = dirname(fileURLToPath(import.meta.url))
const cssPath = join(
  __dirname,
  "..",
  "site",
  "src",
  "styles",
  "starlight-custom.css"
)
const cssSource = readFileSync(cssPath, "utf8")

function parseCssBlocks(css) {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "")
  const blocks = []
  const blockRe = /([^{}]+)\{([^{}]*)\}/g
  for (const match of withoutComments.matchAll(blockRe)) {
    const selector = match[1].replace(/\s+/g, " ").trim()
    const body = match[2]
    const tokens = {}
    const declRe = /(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);?/g
    for (const decl of body.matchAll(declRe)) {
      tokens[decl[1]] = decl[2].trim()
    }
    blocks.push({ selector, tokens })
  }
  return blocks
}

function hexToRgb(hex) {
  const normalized = hex.replace(/^#/, "")
  assert.match(
    normalized,
    /^[0-9a-fA-F]{6}$/,
    `Expected 6-digit hex color, got "${hex}"`
  )
  return [
    Number.parseInt(normalized.slice(0, 2), 16),
    Number.parseInt(normalized.slice(2, 4), 16),
    Number.parseInt(normalized.slice(4, 6), 16)
  ]
}

function relativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map(channel => {
    const srgb = channel / 255
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(fgHex, bgHex) {
  const l1 = relativeLuminance(fgHex)
  const l2 = relativeLuminance(bgHex)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

function findThemeBlock(blocks, matcher) {
  return blocks.find(block =>
    block.selector
      .split(",")
      .map(s => s.trim())
      .some(matcher)
  )
}

const blocks = parseCssBlocks(cssSource)
const darkBlock = findThemeBlock(blocks, s =>
  /:root\[data-theme=(['"])dark\1\]/.test(s)
)
const lightBlock = findThemeBlock(blocks, s =>
  /:root\[data-theme=(['"])light\1\]/.test(s)
)

describe("starlight-custom.css theme scoping", () => {
  it("does not define --sl-color-* tokens in an unscoped bare :root block", () => {
    for (const block of blocks) {
      const selectors = block.selector.split(",").map(s => s.trim())
      const hasBareRoot = selectors.includes(":root")
      const slTokens = Object.keys(block.tokens).filter(k =>
        k.startsWith("--sl-color-")
      )
      assert.ok(
        !(hasBareRoot && slTokens.length > 0),
        `Found unscoped bare :root block overriding Starlight tokens: ${slTokens.join(", ")}`
      )
    }
  })

  it("defines explicit dark (:root:not([data-theme=light]) + [data-theme=dark]) and light blocks", () => {
    assert.ok(darkBlock, "Missing explicit [data-theme='dark'] block")
    assert.ok(
      /:root:not\(\[data-theme=(['"])light\1\]\)/.test(darkBlock.selector),
      "Dark block must also target :root:not([data-theme='light'])"
    )
    assert.ok(lightBlock, "Missing explicit [data-theme='light'] block")
  })

  it("does not override Starlight gray-1 through gray-4 tokens", () => {
    const reserved = [
      "--sl-color-gray-1",
      "--sl-color-gray-2",
      "--sl-color-gray-3",
      "--sl-color-gray-4"
    ]
    for (const block of [darkBlock, lightBlock]) {
      for (const token of reserved) {
        assert.equal(
          block.tokens[token],
          undefined,
          `Block "${block.selector}" must not override ${token}`
        )
      }
    }
  })

  it("defines Expressive Code surface tokens in both dark and light blocks", () => {
    const ecTokens = [
      "--ec-codeBg",
      "--ec-frm-edBg",
      "--ec-frm-trmBg",
      "--ec-frm-trmTtbBg",
      "--ec-frm-edTabBarBg",
      "--ec-brdCol"
    ]
    for (const token of ecTokens) {
      assert.ok(darkBlock.tokens[token], `Dark block missing ${token}`)
      assert.ok(lightBlock.tokens[token], `Light block missing ${token}`)
    }
  })
})

describe("starlight-custom.css WCAG 2.2 contrast (>= 4.5:1)", () => {
  const MIN_RATIO = 4.5

  it("meets 4.5:1 for dark-mode foreground and accent tokens on dark surfaces", () => {
    const t = darkBlock.tokens
    const surfaces = [
      ["--sl-color-bg", t["--sl-color-bg"]],
      ["--sl-color-bg-nav", t["--sl-color-bg-nav"]],
      ["--sl-color-bg-sidebar", t["--sl-color-bg-sidebar"]],
      ["--sl-color-gray-6", t["--sl-color-gray-6"]],
      ["--sl-color-accent-low", t["--sl-color-accent-low"]]
    ]
    const foregrounds = [
      ["--sl-color-white", t["--sl-color-white"]],
      ["--sl-color-text", t["--sl-color-text"]],
      ["--sl-color-text-accent", t["--sl-color-text-accent"]],
      ["--sl-color-accent", t["--sl-color-accent"]],
      ["--sl-color-accent-high", t["--sl-color-accent-high"]],
      ["starlight-dark-gray-2 (#c0c2c7)", "#c0c2c7"]
    ]

    for (const [fgName, fgHex] of foregrounds) {
      for (const [bgName, bgHex] of surfaces) {
        const ratio = contrastRatio(fgHex, bgHex)
        assert.ok(
          ratio >= MIN_RATIO,
          `Dark mode ${fgName} (${fgHex}) on ${bgName} (${bgHex}) contrast ${ratio.toFixed(2)}:1 < ${MIN_RATIO}:1`
        )
      }
    }
  })

  it("meets 4.5:1 for light-mode foreground and accent tokens on light surfaces", () => {
    const t = lightBlock.tokens
    const surfaces = [
      ["--sl-color-bg", t["--sl-color-bg"]],
      ["--sl-color-bg-nav", t["--sl-color-bg-nav"]],
      ["--sl-color-bg-sidebar", t["--sl-color-bg-sidebar"]],
      ["--sl-color-gray-6", t["--sl-color-gray-6"]],
      ["--sl-color-accent-low", t["--sl-color-accent-low"]]
    ]
    const foregrounds = [
      ["--sl-color-white", t["--sl-color-white"]],
      ["--sl-color-text", t["--sl-color-text"]],
      ["--sl-color-text-accent", t["--sl-color-text-accent"]],
      ["--sl-color-accent", t["--sl-color-accent"]],
      ["--sl-color-accent-high", t["--sl-color-accent-high"]],
      ["starlight-light-gray-2 (#353841)", "#353841"]
    ]

    for (const [fgName, fgHex] of foregrounds) {
      for (const [bgName, bgHex] of surfaces) {
        const ratio = contrastRatio(fgHex, bgHex)
        assert.ok(
          ratio >= MIN_RATIO,
          `Light mode ${fgName} (${fgHex}) on ${bgName} (${bgHex}) contrast ${ratio.toFixed(2)}:1 < ${MIN_RATIO}:1`
        )
      }
    }
  })

  it("meets 3.0:1 non-text contrast for dark and light hairlines and scopes CI concurrency to PRs", () => {
    for (const [mode, block, bgHex] of [
      ["dark", darkBlock, "#09090b"],
      ["dark-raised", darkBlock, "#18181b"],
      ["light", lightBlock, "#ffffff"],
      ["light-nav", lightBlock, "#fafafa"]
    ]) {
      for (const token of [
        "--sl-color-hairline",
        "--sl-color-hairline-light"
      ]) {
        const ratio = contrastRatio(block.tokens[token], bgHex)
        assert.ok(
          ratio >= 3.0,
          `${mode} ${token} (${block.tokens[token]}) on ${bgHex} contrast ${ratio.toFixed(2)}:1 < 3.0:1`
        )
      }
    }
    const ciYml = readFileSync(
      join(__dirname, "..", ".github", "workflows", "ci.yml"),
      "utf8"
    )
    assert.match(
      ciYml,
      /cancel-in-progress:\s*\$\{\{\s*github\.event_name\s*==\s*'pull_request'\s*\}\}/
    )
    assert.doesNotMatch(ciYml, /cancel-in-progress:\s*true/)
    assert.match(ciYml, /permissions:\s*\{\}/)
  })

  it("mounts a persistent Starlight Search live status region mirroring Pagefind messages", () => {
    const searchAstro = readFileSync(
      join(__dirname, "..", "site", "src", "components", "Search.astro"),
      "utf8"
    )
    assert.match(searchAstro, /data-st-search-status/)
    assert.match(searchAstro, /role="status"/)
    assert.match(searchAstro, /aria-live="polite"/)
    assert.match(searchAstro, /aria-atomic="true"/)
    assert.match(searchAstro, /new MutationObserver\(syncStatus\)/)
    assert.match(searchAstro, /characterData:\s*true/)
    assert.match(searchAstro, /liveStatus\.textContent\s*=\s*nextMessage/)
    assert.doesNotMatch(
      searchAstro,
      /setAttribute\(['"]role['"],\s*['"]status['"]\)/
    )
    assert.doesNotMatch(searchAstro, /setAttribute\(['"]aria-live['"]/)
  })
})
