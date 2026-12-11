#!/usr/bin/env -S node

import { Array as Arr, Console, Effect, FileSystem, Option, Record } from "effect"
import { packNamesOf } from "#config.ts"
import { BANNED_PACKAGES, CORE_RULES, STANDARD_GLOBS } from "#preset.ts"
import { invocationOf } from "#shared/arguments.ts"
import { CONFIG_FILE, repositoryToolchain } from "#shared/config.ts"
import { failureFrom } from "#shared/devtool.ts"
import { renderFindings, statusOf } from "#shared/finding.ts"
import { filesNamed, submodulesUnder, treeFilesUnder } from "#shared/git.ts"
import { relativeTo, Repository } from "#shared/repository.ts"
import { runDevtool } from "#shared/run.ts"
import { bannedPackageFindings, LOCKFILE, WORKSPACE_MANIFEST } from "#workspace/banned-packages.ts"
import { catalogAgreementFindings } from "#workspace/catalog-agreement.ts"
import { configurationsOf, coreLintFindings, judgedConfigurationsOf } from "#workspace/core-lint.ts"
import { deadPathFindings, listedPathsOf } from "#workspace/dead-paths.ts"
import { exceptedFindings } from "#workspace/exceptions.ts"
import { readsLoaderText, tsOnlyExtensionFindings } from "#workspace/extensions.ts"
import { passThroughFindings } from "#workspace/pass-through.ts"
import { rootFileFindings, rootIncludeIn } from "#workspace/root-files.ts"
import {
	ROOT_MANIFEST,
	rootTaskFindings,
	TURBO_CONFIG,
	turboConfigFindings
} from "#workspace/root-tasks.ts"
import { submoduleFindings } from "#workspace/submodules.ts"
import { readFilesOf, testSystemFindings } from "#workspace/test-system.ts"
import {
	excludeOf,
	loadedTsconfigs,
	tsconfigFindings,
	workspaceFixtureMismatches
} from "#workspace/tsconfigs.ts"
import { installedComponents, tsgoComponentFindings } from "#workspace/tsgo-components.ts"
import { turboKeyFindings } from "#workspace/turbo-key.ts"
import { vendoringFindings } from "#workspace/vendoring.ts"

/**
 * The workspace gate: the checks of the repository as a whole, run once at its root, which read its JSON and its file
 * list and open no TypeScript program, so it costs a fraction of a second where a linter's program costs seconds. It
 * holds every tsconfig to the Effect diagnostics the standard sets and the repository rejects (rejected-diagnostics),
 * the shared base to the installed @effect/tsgo's roster (diagnostic-roster), the root tsconfig to the one Effect
 * plugin block every package inherits (effect-plugin-block), each Effect-free package's tsconfig and manifest to
 * carrying no Effect (effect-free-packages), every file git shows to a TypeScript extension, but a JSON file's loader
 * and its declaration, each holding its code alone (ts-only-extensions, workspace/extensions.ts), every oxlint override
 * glob and side-effect-free listing to naming a file and every exception to excusing a finding (dead-paths, which no
 * exception excuses), every root script named as a generic
 * turbo task to a root task turbo.json registers, so no `turbo run` passes over the root's own files (root-tasks),
 * turbo.json, the one configuration of turbo's at the root, no turbo.jsonc beside or instead of it (turbo-config),
 * to passing NODE_COMPILE_CACHE to every task, so no task keeps Node's compile cache in a tmpfs
 * (turbo-compile-cache), and pnpm's workspace, the root's, so no task's pnpm run reads a vendored package's own workspace
 * (turbo-pnpm-workspace, workspace/pass-through.ts), every TypeScript file under no workspace package to a path the root
 * tsconfig's include names, which the root's typecheck and its lint (`toolchain-oxlint-root`) both read, and the root's
 * oxlint script to that lint (root-files), and the test system's gates (workspace/test-system.ts): no worker flag in a
 * script and no plant, and, in a repository that runs the properties pack, no Vitest configuration, by its name or a
 * Vite configuration's syntax, no numbered shard of a test module and no oxlint override that holds a test module to
 * less than its shape; and the banned-packages law (workspace/banned-packages.ts): no manifest, catalog or lockfile
 * importer of the repository names a banned package, which no exception excuses; the catalog agreement
 * (workspace/catalog-agreement.ts): every pnpm workspace in the tree at any depth, its own or a submodule's, states
 * each entry it shares with the root's at the root's versions, with the root's release-age exclusions of it, a
 * versioned one naming the root's versions alone, which no exception excuses; the components law
 * (workspace/tsgo-components.ts): every component @effect/tsgo patches that the repository installs, tsrs among them,
 * is at a version the installed @effect/tsgo ships a patched build of, which no exception excuses; the core lint set
 * (workspace/core-lint.ts): every oxlint configuration the repository holds, a vendored package's among them, loads the
 * dev tools' plugin and holds every core rule at error, as oxlint resolves it, which no exception excuses; and, in a
 * repository that vendors by snapshot (vendor/VENDORED.json), the vendoring rule (workspace/vendoring.ts): no
 * .gitmodules, gitlink or nested repository, nothing under vendor/ but the vendored trees and their manifest, and each
 * vendored tree the tree its entry records, which no exception excuses either; and the submodule checkouts
 * (workspace/submodules.ts): every submodule the index records, at any depth, checked out at the commit its gitlink
 * records, so no tool runs another commit's files than the repository's, which no exception excuses; and the
 * submodules' key in turbo's hash (workspace/turbo-key.ts): in a repository whose index records a submodule,
 * turbo.json's globalEnv lists TOOLCHAIN_SUBMODULES, which toolchain-turbo sets to the submodules' checkouts and their
 * files' changes, so no task replays a pass another commit of a submodule gave, which no exception excuses. Every oxlint configuration is read once, as oxlint resolves it (core-lint.ts
 * judgedConfigurationsOf): the core lint set judges each, the repository's own at any depth and its vendored packages'
 * at any depth beneath them, and the test system's gates and the dead paths read every one of the repository's own, its
 * globs from its directory. The repository's
 * decisions come from its toolchain.config.ts: its rejected diagnostics, its Effect-free packages, and its exceptions,
 * which excuse the files they list, each by its plain path as written, from one of these rules and name no other
 * (workspace/exceptions.ts). `--fixtures` runs the tsconfig gate against its fixture workspaces instead. Exit status
 * 1 means findings, 2 that the gate itself failed.
 */

/** The fixture workspaces against the tsconfig gate, directory for directory. */
const checkFixtures = Effect.gen(function* () {
	const { root } = yield* Repository
	const workspaces = yield* workspaceFixtureMismatches
	const shown = relativeTo(root)
	yield* Console.log(
		Arr.isReadonlyArrayNonEmpty(workspaces.mismatches)
			? Arr.join(
					[
						...Arr.map(
							workspaces.mismatches,
							(mismatch) =>
								`${shown(mismatch.workspace)}: missing [${Arr.join(Arr.map(mismatch.missing, shown), ", ")}] unexpected [${Arr.join(Arr.map(mismatch.unexpected, shown), ", ")}]`
						),
						`workspace-gate fixtures: ${String(workspaces.mismatches.length)} workspace(s) disagree with the tsconfig gate`
					],
					"\n"
				)
			: `workspace-gate fixtures: the tsconfig gate agrees with its ${String(workspaces.workspaces)} workspaces`
	)
	return statusOf(workspaces.mismatches)
})

/** Every finding of the gate over the repository, less those its exceptions excuse. */
const checkRepository = Effect.gen(function* () {
	const { root, packages, vendored } = yield* Repository
	const config = yield* repositoryToolchain
	const fs = yield* FileSystem.FileSystem
	const read = (path: string) =>
		fs
			.readFileString(`${root}/${path}`)
			.pipe(Effect.mapError(failureFrom(`${path} could not be read`)))
	const tree = yield* treeFilesUnder(root)
	const files = Arr.map(tree.own, relativeTo(root))
	const lint = yield* judgedConfigurationsOf(
		root,
		configurationsOf(root, files, tree.foreign, vendored)
	)
	const tsconfigs = yield* loadedTsconfigs({ root, packages, files, effectFree: config.effectFree })
	const tsconfigGate = yield* tsconfigFindings(tsconfigs, Record.keys(config.rejected.diagnostics))
	const loaderTexts = yield* Effect.forEach(
		Arr.filter(files, readsLoaderText),
		(path) => Effect.map(read(path), (text) => [path, text] as const),
		{ concurrency: "unbounded" }
	)
	const texts = new Map(loaderTexts)
	const textOf = (path: string) => Option.fromUndefinedOr(texts.get(path))
	const extensions = tsOnlyExtensionFindings({ root, files, textOf })
	const { read: testFiles, runs } = yield* readFilesOf({ root, files, read })
	const testSystem = testSystemFindings(
		{ root, files, read: testFiles, runs, lint: lint.own },
		packNamesOf(config.packs)
	)
	const statedLint = yield* Effect.forEach(lint.own, (configuration) => {
		const path = relativeTo(root)(configuration.file)
		return Effect.map(read(path), (text) => ({
			path,
			text,
			globs: Arr.flatMap(configuration.overrides, (override) => [
				...override.files,
				...override.excludeFiles
			]),
			listed: listedPathsOf([
				configuration.top.resolved,
				...Arr.map(configuration.overrides, (override) => override.resolved)
			])
		}))
	})
	const toolchainText = yield* read(CONFIG_FILE)
	const deadPaths = deadPathFindings({
		root,
		files,
		lint: statedLint,
		standard: STANDARD_GLOBS
	})
	const manifest = yield* read(ROOT_MANIFEST)
	const turboPresent = yield* fs
		.exists(`${root}/${TURBO_CONFIG}`)
		.pipe(Effect.mapError(failureFrom(`${TURBO_CONFIG} could not be read`)))
	const turbo = turboPresent ? yield* Effect.asSome(read(TURBO_CONFIG)) : Option.none<string>()
	const rootTasks = yield* rootTaskFindings({ root, manifest, turbo })
	const passThrough = yield* passThroughFindings({ root, turbo })
	const submodules = yield* submodulesUnder(root)
	const turboKey = yield* turboKeyFindings({ root, turbo, submodules })
	const rootFiles = yield* rootFileFindings({
		root,
		files,
		packages: Arr.map(packages, relativeTo(root)),
		include: yield* rootIncludeIn(tsconfigs.rootTsconfig),
		exclude: excludeOf(root, tsconfigs.rootTsconfig),
		tsconfig: tsconfigs.rootTsconfig.text,
		manifest
	})
	const optionalText = (path: string) =>
		Effect.flatMap(
			fs.exists(`${root}/${path}`).pipe(Effect.mapError(failureFrom(`${path} could not be read`))),
			(present) => (present ? Effect.asSome(read(path)) : Effect.succeed(Option.none<string>()))
		)
	const manifestPaths = Arr.dedupe(
		Arr.map([root, ...packages], (directory) => relativeTo(root)(`${directory}/${ROOT_MANIFEST}`))
	)
	const manifests = yield* Effect.forEach(manifestPaths, (path) =>
		Effect.map(read(path), (text) => ({ path, text }))
	)
	const workspace = yield* optionalText(WORKSPACE_MANIFEST)
	const bannedPackages = yield* bannedPackageFindings({
		root,
		banned: [...BANNED_PACKAGES, ...config.bannedPackages],
		manifests,
		workspace,
		lockfile: yield* optionalText(LOCKFILE)
	})
	const rootWorkspace = `${root}/${WORKSPACE_MANIFEST}`
	const workspaces = filesNamed(tree, WORKSPACE_MANIFEST)
	const vendoredWorkspaces = yield* Effect.forEach(
		Arr.filter(workspaces, (file) => file !== rootWorkspace),
		(file) => Effect.map(read(relativeTo(root)(file)), (text) => ({ file, text }))
	)
	const catalogAgreement = yield* catalogAgreementFindings({
		root: Option.map(workspace, (text) => ({ file: rootWorkspace, text })),
		vendored: vendoredWorkspaces,
		readPatch: (file) => read(relativeTo(root)(file))
	})
	const components = yield* installedComponents
	const vendoring = yield* vendoringFindings(root, files)
	const findings = exceptedFindings({
		root,
		toolchain: { path: CONFIG_FILE, text: toolchainText, exceptions: config.exceptions },
		findings: [
			...tsconfigGate,
			...extensions,
			...testSystem,
			...deadPaths,
			...turboConfigFindings(root, files),
			...rootTasks,
			...passThrough,
			...turboKey,
			...rootFiles,
			...bannedPackages,
			...catalogAgreement,
			...tsgoComponentFindings(components),
			...coreLintFindings([...lint.own, ...lint.vendored], CORE_RULES),
			...vendoring,
			...submoduleFindings(root, submodules)
		]
	})
	yield* Console.log(renderFindings({ tool: "workspace-gate", root, findings }))
	return statusOf(findings)
})

const main = Effect.gen(function* () {
	const invocation = yield* invocationOf(["--fixtures"])
	return invocation.flags.has("--fixtures") ? yield* checkFixtures : yield* checkRepository
})

runDevtool(main)
