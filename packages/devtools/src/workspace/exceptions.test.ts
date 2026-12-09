/**
 * The workspace gate's exceptions (src/workspace/exceptions.ts, rules.ts Exceptions), judged by use and parsed when the
 * toolchain is read. Searched over a repository's findings of two exemptable rules, each at a file of its own, and its
 * exceptions' entries, each at a finding's file or a directory above it (live), or at a finding's file of the other
 * rule, at a finding's file in another case, or at a file no finding holds (unused): the gate must keep exactly the
 * findings no live entry names, compared as written, and give each unused entry a dead-paths finding at its line of
 * toolchain.config.ts, where an entry stood if its path named any file, and folded case. And exhausted over the paths
 * and rules an exception may state: a plain path or directory is read, while a path with a `.`, `..` or empty segment,
 * a leading "/" or a backslash, "./" above all, whose dots dropped prefixed every file and excused its rule everywhere,
 * and an exception of dead-paths, which judges the exceptions and so could excuse its own finding, are refused (neon-r2
 * gate-model#5).
 *
 * Oracle: the specification, the module's JSDoc: an exception excuses its rule's findings at the path it names as
 * written, and one that excuses none is a finding no exception excuses.
 */
import { assert } from "@bjornpagen/testing/assert"
import { property } from "@bjornpagen/testing/property"
import { Effect } from "effect"
import {
	cases,
	expectedOf,
	featuresOf,
	outcomeOf,
	readOf,
	statedPaths
} from "#workspace/exceptions.fixtures.ts"

export const exceptionsExcuseByUse = property.explore(cases, {
	needs: {},
	situations: [
		"an entry at its finding's file",
		"an entry at a directory above its finding",
		"an entry of the other rule at a finding's file",
		"an entry at a finding's file in another case",
		"an entry at a file with no finding"
	],
	check: (_resources, c) => (one) =>
		Effect.sync(() => {
			c.noteAll(featuresOf(one))
			assert.deepEqual(outcomeOf(one), expectedOf(one))
		}),
	oracle: {
		kind: "specification",
		name: "an exception excuses its rule's findings at the path it names as written, and one that excuses none is a dead-paths finding"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/exceptions.ts",
			original: '\t\t...Arr.map(unused, (entry): WorkspaceFinding<"dead-paths"> => ({\n',
			replacement:
				'\t\t...Arr.map(Arr.empty<Entry>(), (entry): WorkspaceFinding<"dead-paths"> => ({\n',
			why: "An exception that excuses no finding stays silent, as one whose path named a file did: it outlives its finding and excuses the next at its path unseen; the property fails at every unused entry."
		},
		{
			file: "packages/devtools/src/workspace/exceptions.ts",
			original: `\t\t\t: finding.file === \`\${root}/\${entry.path}\`)\n`,
			replacement: `\t\t\t: Str.toLowerCase(finding.file) === Str.toLowerCase(\`\${root}/\${entry.path}\`))\n`,
			why: "A path is compared case-folded, as isAt compared it: an entry at a finding's file in another case excuses it; the property fails at that entry."
		},
		{
			file: "packages/devtools/src/workspace/exceptions.ts",
			original: `\t\t\t? Str.startsWith(\`\${root}/\${entry.path}\`)(finding.file)\n`,
			replacement: `\t\t\t? finding.file === \`\${root}/\${entry.path}\`\n`,
			why: "A directory's entry names no file beneath it: a finding it was written for stays, and the entry is reported unused; the property fails at an entry at a directory above its finding."
		}
	]
})

export const exceptionPathsAreParsed = property.exhaust(statedPaths, {
	box: "an exception of root-files at a.ts, src/a.ts, src/, ./, ./a.ts, src/../a.ts, /a.ts, src//a.ts, src\\a.ts, the empty path and /, and one of dead-paths at toolchain.config.ts",
	needs: {},
	situations: [],
	check: () => (stated) =>
		Effect.sync(() => {
			assert.deepEqual(
				{ path: stated.path, read: readOf(stated) },
				{ path: stated.path, read: stated.read }
			)
		}),
	oracle: {
		kind: "specification",
		name: "rules.ts Exceptions: a plain repository-relative path or directory of an exemptable rule, nothing else"
	},
	kept: [],
	kills: [
		{
			file: "packages/devtools/src/workspace/rules.ts",
			original: "const Paths = Schema.Array(ExceptionPath)\n",
			replacement: "const Paths = Schema.Array(Schema.String)\n",
			why: "Any string is an exception's path, as it was: ./, whose dots dropped prefixed every file, is read, and with it any exemptable rule is off repository-wide; the property fails at every refused path."
		},
		{
			file: "packages/devtools/src/workspace/rules.ts",
			original: '\t"ts-only-extensions",\n\t"root-tasks",\n',
			replacement: '\t"ts-only-extensions",\n\t"dead-paths",\n\t"root-tasks",\n',
			why: "dead-paths is exemptable again, as it was: an exception of dead-paths at toolchain.config.ts, the file its findings point into, excuses the check of the exceptions; the property fails at that exception."
		}
	]
})
