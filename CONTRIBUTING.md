# Contributing to MCP Tool Registry

The MCP Tool Registry is a metadata-only registry for MCP Tool Shop tools. It maintains the canonical index of available tools and bundles.

## Development Setup

Requires Node.js >= 20 (Node.js 22 LTS recommended).

```bash
git clone https://github.com/mcp-tool-shop-org/mcp-tool-registry.git
cd mcp-tool-registry
npm ci
```

## Running Tests, Linting, and Fuzzing

Before opening a pull request, run the full local verification suite:

```bash
npm run lint:code      # Strict ESLint check (--max-warnings 0)
npm run format:check   # Prettier formatting check
npm test               # Schema validation, policy, compat fixtures, health SLOs, unit tests, and fuzz tests
npm run test:unit      # Registry integrity tests (node --test)
npm run test:fuzz      # fast-check property-based fuzz tests
npm run build:derived  # Regenerate derived search/index artifacts in dist/
npm run test:search    # Query CLI smoke tests
npm run test:site      # Derived artifact smoke tests
npm run verify-pack    # Verify npm tarball contents
npm audit              # Dependency vulnerability check
```

To run strict lint, formatting, and the full test suite together:

```bash
npm run lint
```

## Adding or Updating a Tool

1. **Add an entry to `registry.json`** with the following fields:
   - `id`: lower-kebab-case identifier (e.g., `file-compass`)
   - `name`: Human-readable tool name
   - `description`: Clear, concise description of what the tool does (>= 10 characters, no `TODO`)
   - `repo`: HTTPS GitHub repository URL
   - `install`: Installation config:
     - `type`: `"git"` (current standard)
     - `url`: HTTPS Git clone URL
     - `default_ref`: Default branch/tag to use (usually `main`)
   - `tags`: Array of lowercase hyphenated searchable tags
   - `defaults` (optional): Default settings like `safe_run: true`

2. **Example entry:**

   ```json
   {
     "id": "my-tool",
     "name": "My Tool",
     "description": "Does something useful",
     "repo": "https://github.com/mcp-tool-shop-org/my-tool",
     "install": {
       "type": "git",
       "url": "https://github.com/mcp-tool-shop-org/my-tool.git",
       "default_ref": "main"
     },
     "tags": ["utility"],
     "defaults": { "safe_run": true }
   }
   ```

   **Note**: Please keep the `tools` array sorted alphabetically by `id` to minimize merge conflicts.

3. **Validate locally:**

   ```bash
   npm run lint
   ```

4. **Submit a pull request** from a feature branch against `main`.

## Guidelines & Policy

See [docs/registry-guidelines.md](docs/registry-guidelines.md) for detailed rules on IDs, tags, and required fields.

## Curation & Collections

Tools can be highlighted in `curation/featured.json`. This file drives the "Featured" section and "Collections" on the explorer site.

- **Featured**: A list of high-quality, verified tools meant for broad visibility.
- **Collections**: Thematic groupings (e.g., "Security Tools", "Starter Pack").

To propose adding a tool to a collection, edit `curation/featured.json` in your PR. Ensure the `id` exactly matches the tool's ID in `registry.json`. Validations will fail if the ID does not exist.

## Breaking Changes

If you are modifying the schema itself (e.g., adding required fields):

1. Consult [docs/versioning.md](docs/versioning.md).
2. Run the Breaking Change Checklist:
   - [ ] Bump `schema_version` in `registry.json`
   - [ ] Update `schema/registry.schema.json`
   - [ ] Verify backward compatibility for consumers where possible

## Common Errors

- **Missing ID**: Every tool must have a unique lower-kebab-case `id`.
- **Invalid URL**: Ensure `repo` and `install.url` are valid HTTPS URLs.
- **Validation Failure**: Run `npm run validate` and `npm run policy` to see exactly which field failed.

## Schema Updates

If you need to update `schema/registry.schema.json`:

1. Update the schema with your changes.
2. Validate that all existing `registry.json` entries and compatibility fixtures still validate (`npm test`).
3. Document the schema change in your PR description.

## Tags and Bundles

### Using Tags

Tags help users discover tools by category or capability:

- Use lowercase, hyphenated tags
- Be consistent with existing tags
- Include 2-4 relevant tags per tool

Common tag categories:

- **Functional**: automation, search, navigation, orchestration, scheduling
- **Domain**: image, audio, video, filesystem, database, api
- **Platform**: comfyui, pytorch, transformers, openai
- **Tool type**: cli, library, agent, integration

### Bundles

Bundles are curated collections in `bundles/`:

- **core.json**: Essential utilities
- **agents.json**: Agent orchestration tools
- **ops.json**: Operations and infrastructure
- **evaluation.json**: Testing and benchmarking tools

To add a tool to a bundle, update its tags or the corresponding rule file in `bundles/rules/` and run `npm run bundles:build`.

## Pull Request & CI Workflow

1. Fork or branch from `main` (do not push directly to `main`).
2. Keep changes focused and formatted (`npm run format`).
3. If you add, move, or remove tracked files, refresh the repository map (`npx --yes @dogfood-lab/atlas@1.28.0 map && npx --yes @dogfood-lab/atlas@1.28.0 check`).
4. Open a pull request against `main`. CI verifies:
   - Atlas structural boundaries (`atlas check`)
   - Strict ESLint (`eslint --max-warnings 0`) and Prettier formatting
   - Registry JSON Schema, policy rules, compatibility fixtures, and health SLOs
   - Unit tests (`tests/registry-integrity.test.mjs`) and `fast-check` property-based fuzz tests (`tests/fuzz.property.test.js`)
   - Derived artifact generation, search/site smoke tests, and `npm pack` verification
   - Dependency audit (`npm audit`) and CodeQL static analysis

## Release Process

Releases are cut from annotated semver tags (`vX.Y.Z`) matching `package.json` via `.github/workflows/publish.yml` with npm OIDC provenance and Sigstore SLSA build attestations.

## What's Stable?

- `registry.json` schema
- Tool ID format
- Install config format

What may change:

- Exact fields on tool entries (new optional fields may be added)
- Bundle organization
- Tag taxonomy

## Questions?

Open an issue or discussion in the [MCP Tool Shop](https://github.com/mcp-tool-shop-org) organization.
