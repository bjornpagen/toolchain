#!/usr/bin/env -S node

import { Array as Arr, Console, Effect, FileSystem, Option, Record, String as Str } from "effect"
import { packNamesOf } from "#config.ts"
import { BANNED_PACKAGES, STANDARD_GLOBS } from "#preset.ts"
import { invocationOf } from "#shared/arguments.ts"
import {
	CONFIG_FILE,
	LINT_CONFIG_FILE,
	repositoryLint,
	repositoryToolchain
} from "#shared/config.ts"
import { failureFrom } from "#shared/devtool.ts"
import { renderFindings, statusOf } from "#shared/finding.ts"
import { filesNamedUnder, gitFilesUnder } from "#shared/git.ts"
import { relativeTo, Repository } from "#shared/repository.ts"
import { runDevtool } from "#shared/run.ts"
import { bannedPackageFindings, LOCKFILE, WORKSPACE_MANIFEST } from "#workspace/banned-packages.ts"
import { catalogAgreementFindings } from "#workspace/catalog-agreement.ts"
import { repositoryCoreLintFindings } from "#workspace/core-lint.ts"
import { deadPathFindings, listedPathsOf } from "#workspace/dead-paths.ts"
import { readsLoaderText, tsOnlyExtensionFindings } from "#workspace/extensions.ts"
import { passThroughFindings } from "#workspace/pass-through.ts"
import { rootFileFindings, rootIncludeIn } from "#workspace/root-files.ts"
import {
	ROOT_MANIFEST,
	rootTaskFindings,
	TURBO_CONFIG,
	turboConfigFindings
} from "#workspace/root-tasks.ts"
import type { Exceptions, WorkspaceFinding } from "#workspace/rules.ts"
import { readFilesOf, testSystemFindings } from "#workspace/test-system.ts"
import {
	excludeOf,
	loadedTsconfigs,
	tsconfigFindings,
	workspaceFixtureMismatches
} from "#workspace/tsconfigs.ts"
import { installedComponents, tsgoComponentFindings } from "#workspace/tsgo-components.ts"
import { vendoringFindings } from "#workspace/vendoring.ts"

/**
 * The workspace gate: the checks of the repository as a whole, run once at its root, which read its JSON and its file
 * list and open no TypeScript program, so it costs a fraction of a second where a linter's program costs seconds. It
 * holds every tsconfig to the Effect diagnostics the standard sets and the repository rejects (rejected-diagnostics),
 * the shared base to the installed @effect/tsgo's roster (diagnostic-roster), the root tsconfig to the one Effect
 * plugin block every package inherits (effect-plugin-block), each Effect-free package's tsconfig and manifest to
 * carrying no Effect (effect-free-packages), every file git shows to a TypeScript extension, but a JSON file's loader
 * and its declaration, each holding its code alone (ts-only-extensions, workspace/extensions.ts), every oxlint override
 * glob, exception path and side-effect-free listing to naming a file (dead-paths), every root script named as a generic
 * turbo task to a root task turbo.json registers, so no `turbo run` passes over the root's own files (root-tasks),
 * turbo.json, the one configuration of turbo's at the root, no turbo.jsonc beside or instead of it (turbo-config),
 * to passing NODE_COMPILE_CACHE to every task, so no task keeps Node's compile cache in a tmpfs
 * (turbo-compile-cache), and pnpm's verified install, so no task's pnpm run verifies a vendored package's own workspace
 * (turbo-pnpm-verified, workspace/pass-through.ts), every TypeScript file under no workspace package to a path the root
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
 * vendored tree the tree its entry records, which no exception excuses either. The repository's decisions come from its
 * toolchain.config.ts: its rejected diagnostics, its Effect-free packages, and its exceptions, which excuse the files
 * they list from one of these rules and name no other. `--fixtures` runs the tsconfig gate against its fixture
 * workspaces instead. Exit status 1 means findings, 2 that the gate itself failed.
 */

/** A path with its `.` segments dropped, so a root package's `<root>/./package.json` is `<root>/package.json`. */
const withoutDots = (path: string): string =>
	Arr.join(
		Arr.filter(Str.split("/")(path), (segment) => segment !== "."),
		"/"
	)

/** Whether an exception's path, relative to `root`, names the file or a directory above it: a path that ends in "/"
 * names a directory, any other one file, compared case-insensitively. */
const isAt =
	(root: string, file: string) =>
	(path: string): boolean => {
		const folded = Str.toLowerCase(withoutDots(file))
		const named = Str.toLowerCase(withoutDots(`${root}/${path}`))
		return Str.endsWith("/")(path) ? Str.startsWith(named)(folded) : folded === named
	}

/** Whether the repository's exceptions excuse a finding: one names its rule and a path at or above its file. An
 * exception names an exemptable rule alone (Exceptions), so none excuses a mandatory rule's finding. */
const isExcepted = (exceptions: Exceptions, root: string, finding: WorkspaceFinding): boolean =>
	Arr.some(
		exceptions,
		(exception) =>
			exception.rule === finding.rule && Arr.some(exception.files, isAt(root, finding.file))
	)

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
	const tracked = yield* gitFilesUnder(root)
	const files = Arr.map(tracked, relativeTo(root))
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
	const lint = yield* repositoryLint
	const { read: testFiles, runs } = yield* readFilesOf({ root, files, read })
	const testSystem = testSystemFindings(
		{
			root,
			files,
			read: testFiles,
			runs,
			lint: { path: LINT_CONFIG_FILE, overrides: lint.overrides }
		},
		packNamesOf(config.packs)
	)
	const lintText = yield* read(LINT_CONFIG_FILE)
	const globs = Arr.flatMap(lint.overrides, (override) => [
		...override.files,
		...override.excludeFiles
	])
	const listed = listedPathsOf([
		lint.rules,
		...Arr.map(lint.overrides, (override) => override.rules)
	])
	const toolchainText = yield* read(CONFIG_FILE)
	const deadPaths = deadPathFindings({
		root,
		files,
		lint: { path: LINT_CONFIG_FILE, text: lintText, globs, listed },
		toolchain: { path: CONFIG_FILE, text: toolchainText, exceptions: config.exceptions },
		standard: STANDARD_GLOBS
	})
	const manifest = yield* read(ROOT_MANIFEST)
	const turboPresent = yield* fs
		.exists(`${root}/${TURBO_CONFIG}`)
		.pipe(Effect.mapError(failureFrom(`${TURBO_CONFIG} could not be read`)))
	const turbo = turboPresent ? yield* Effect.asSome(read(TURBO_CONFIG)) : Option.none<string>()
	const rootTasks = yield* rootTaskFindings({ root, manifest, turbo })
	const passThrough = yield* passThroughFindings({ root, turbo })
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
	const manifestPaths = Arr.dedupe([
		ROOT_MANIFEST,
		...Arr.map(packages, (directory) => `${relativeTo(root)(directory)}/${ROOT_MANIFEST}`)
	])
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
	const workspaces = yield* filesNamedUnder(root, WORKSPACE_MANIFEST)
	const vendoredWorkspaces = yield* Effect.forEach(
		Arr.filter(workspaces, (file) => file !== rootWorkspace),
		(file) => Effect.map(read(relativeTo(root)(file)), (text) => ({ file, text }))
	)
	const catalogAgreement = yield* catalogAgreementFindings({
		root: Option.map(workspace, (text) => ({ file: rootWorkspace, text })),
		vendored: vendoredWorkspaces
	})
	const components = yield* installedComponents
	const coreLint = yield* repositoryCoreLintFindings(root, files, [...packages, ...vendored])
	const vendoring = yield* vendoringFindings(root, files)
	const findings = Arr.filter(
		[
			...tsconfigGate,
			...extensions,
			...testSystem,
			...deadPaths,
			...turboConfigFindings(root, files),
			...rootTasks,
			...passThrough,
			...rootFiles,
			...bannedPackages,
			...catalogAgreement,
			...tsgoComponentFindings(components),
			...coreLint,
			...vendoring
		],
		(finding: WorkspaceFinding) => !isExcepted(config.exceptions, root, finding)
	)
	yield* Console.log(renderFindings({ tool: "workspace-gate", root, findings }))
	return statusOf(findings)
})

const main = Effect.gen(function* () {
	const invocation = yield* invocationOf(["--fixtures"])
	return invocation.flags.has("--fixtures") ? yield* checkFixtures : yield* checkRepository
})

runDevtool(main)
