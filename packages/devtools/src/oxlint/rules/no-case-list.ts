import { isTestScope } from "@bjornpagen/testing/scope"
import { Array as Arr, Option, Schema, String as Str } from "effect"
import {
	type AnyNode,
	configured,
	type Context,
	isFileAt,
	type NodeOf,
	withMessages
} from "#oxlint/rule.ts"

/**
 * What a generator draws: the members of the list it is handed (`element`), the one value it is handed (`constant`),
 * an integer between the two bounds it is handed (`int`), one value for each value of the generator it is handed
 * (`map`, `span`, `drawn`, `sketched`, `aimed`), or a value of one of the generators it is handed (`oneOf`,
 * `weighted`, `proportional`).
 */
const Draws = Schema.Literals(["list", "value", "range", "each", "union"])

type Draws = typeof Draws.Type

/**
 * Where a search holds its space: an argument of its call, by its place (`property.explore(space, spec)` holds it at
 * index 0), or a field of the spec it is handed first (`exhaust({ generator }, check)` holds it in `generator`).
 */
const Holds = Schema.Union([
	Schema.Struct({
		kind: Schema.Literal("argument"),
		index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
	}),
	Schema.Struct({ kind: Schema.Literal("field"), name: Schema.String })
])

type Holds = typeof Holds.Type

/** A path the options name from the repository root: a directory as `src/planted/`, or one file; never the root. */
const directoryOf = (path: string): string =>
	Str.endsWith("/")(path) ? Str.slice(0, -1)(path) : path

const CasePath = Schema.String.check(
	Schema.makeFilter((path: string) => directoryOf(path) !== "", {
		expected: "a directory (src/planted/) or a file, from the repository root"
	})
)

/** An export, by the module it is imported from and its names there. */
const Exported = Schema.Struct({ module: Schema.String, names: Schema.Array(Schema.String) })

const OptionsFields = Schema.Struct({
	searches: Schema.Array(
		Schema.Struct({ module: Schema.String, name: Schema.String, space: Holds })
	),
	generators: Schema.Array(
		Schema.Struct({ module: Schema.String, names: Schema.Array(Schema.String), draws: Draws })
	),
	mints: Schema.Array(Exported),
	cases: Schema.Array(CasePath),
	dictionaries: Schema.Array(Schema.String)
})

/** What an export the options name is to the rule: a search and where it holds its space, a generator and what it
 * draws, or a dictionary's mint. */
type Role =
	| Readonly<{ kind: "search"; space: Holds }>
	| Readonly<{ kind: "generator"; draws: Draws }>
	| Readonly<{ kind: "mint" }>

/** Every export the options name, by its module and name, with its role. */
const namedOf = (
	options: typeof OptionsFields.Type
): ReadonlyArray<readonly [module: string, name: string, role: Role]> => [
	...Arr.map(
		options.searches,
		(search) =>
			[search.module, search.name, { kind: "search", space: search.space } as const] as const
	),
	...Arr.flatMap(options.generators, (generator) =>
		Arr.map(
			generator.names,
			(name) =>
				[generator.module, name, { kind: "generator", draws: generator.draws } as const] as const
		)
	),
	...Arr.flatMap(options.mints, (mint) =>
		Arr.map(mint.names, (name) => [mint.module, name, { kind: "mint" } as const] as const)
	)
]

/**
 * The searches and generators by the module they are imported from, as the code imports it
 * (`@bjornpagen/testing/property`), each search by the name it is called by (`exhaust`, or `property.explore` for a
 * member of a named import) with where it holds its space (the first argument of `property.explore`, `exhaust`'s
 * spec field `generator`, `explore`'s `draw`), each generator with what it draws, and the mints of a dictionary
 * (`dictionary(items)`), whose list is a vocabulary of the domain: the testing library's own (its oxlint module's
 * CASE_LISTS) beside a repository's own search helpers and generators, each export named once, in one role. Then the
 * files whose own lists are lists of cases beyond test scope, whose lists always are: a directory (`src/planted/`), or
 * one file, from the repository root; and the dictionary doors in test scope, as the code imports them, whose exports
 * are dictionaries.
 */
const Options = OptionsFields.check(
	Schema.makeFilter(
		(options: typeof OptionsFields.Type) => {
			const named = Arr.map(namedOf(options), ([module, name]) => `${module} ${name}`)
			return new Set(named).size === named.length
		},
		{ expected: "every export named once, as one search, one generator or one mint" }
	)
)

/** The roles of the options' exports, by module, then by name. */
const rolesOf = (options: typeof Options.Type): ReadonlyMap<string, ReadonlyMap<string, Role>> => {
	const roles = new Map<string, Map<string, Role>>()
	for (const [module, name, role] of namedOf(options)) {
		const named = roles.get(module) ?? new Map<string, Role>()
		named.set(name, role)
		roles.set(module, named)
	}
	return roles
}

type Scope = ReturnType<Context["sourceCode"]["getScope"]>

type Variable = Scope["variables"][number]

/** Where a list of cases is written: in this file at a node, or in a module of the tests this file imports it from. */
type Origin =
	| Readonly<{ kind: "written"; list: AnyNode }>
	| Readonly<{ kind: "imported"; module: string }>

/**
 * What makes a space a list of cases: the members of a list of cases, the indices of one (`int(0, xs.length - 1)`),
 * one value (`constant(x)`, `int(n, n)`), or a choice of two or more generators each of which is one of these.
 */
type CaseList =
	| Readonly<{ kind: "members"; origin: Origin }>
	| Readonly<{ kind: "indices"; origin: Origin }>
	| Readonly<{ kind: "single" }>
	| Readonly<{ kind: "choice"; arms: Arr.NonEmptyReadonlyArray<CaseList> }>

/** What an import binding names: every export of its module (a namespace), its default export, or one export. */
type Imported =
	| Readonly<{ kind: "namespace"; module: string }>
	| Readonly<{ kind: "default"; module: string }>
	| Readonly<{ kind: "named"; module: string; name: string }>

/**
 * What an expression is, its names followed: an expression of this file that names nothing further (a literal, a
 * call, a parameter, a global, a member of what is no literal), or an import and the members read off it.
 */
type Target =
	| Readonly<{ kind: "expression"; node: AnyNode }>
	| Readonly<{ kind: "import"; imported: Imported; members: ReadonlyArray<string> }>

/** What a property lookup in an object literal finds: the property, no property of the name, or what no syntax tells
 * (a computed key, an accessor, a spread of what is no literal). */
type Lookup =
	| Readonly<{ kind: "found"; property: NodeOf<"Property"> }>
	| Readonly<{ kind: "absent" }>
	| Readonly<{ kind: "unknown" }>

/** An analysis of a node, once a node: in progress (so a cycle reaches it), or its answer. */
type Memo<A> = Readonly<{ kind: "visiting" }> | Readonly<{ kind: "done"; value: A }>

/**
 * An analysis memoized by the node it reads, through type assertions: each node is analysed once, siblings that share
 * a node share its answer, and a node reached again while its own analysis runs (a cycle of constants) answers
 * `onCycle`. Every analysis is so bounded by the nodes it reads.
 */
const memoized = <A>(onCycle: A, compute: (node: AnyNode) => A): ((node: AnyNode) => A) => {
	const cache = new Map<AnyNode, Memo<A>>()
	return (expression) => {
		const node = bare(expression)
		const entry = cache.get(node)
		if (entry !== undefined) {
			return entry.kind === "visiting" ? onCycle : entry.value
		}
		cache.set(node, { kind: "visiting" })
		const value = compute(node)
		cache.set(node, { kind: "done", value })
		return value
	}
}

/** An expression as written, through type assertions, `satisfies`, non-null assertions and instantiations. */
const bare = (node: AnyNode): AnyNode =>
	node.type === "TSAsExpression" ||
	node.type === "TSSatisfiesExpression" ||
	node.type === "TSNonNullExpression" ||
	node.type === "TSTypeAssertion" ||
	node.type === "TSInstantiationExpression"
		? bare(node.expression)
		: node

/** A literal that is no generator and no list: a weight, a label. */
const isPrimitiveLiteral = (node: AnyNode): boolean =>
	(node.type === "Literal" && !("regex" in node)) ||
	node.type === "TemplateLiteral" ||
	node.type === "UnaryExpression"

/** The signs an integer is written with, by their operator: what each multiplies its operand by. */
const SIGNS: ReadonlyMap<string, number> = new Map([
	["-", -1],
	["+", 1]
])

/** The operators an integer is computed by from two, and what each computes. */
const ARITHMETIC: ReadonlyMap<string, (left: number, right: number) => number> = new Map([
	["+", (left: number, right: number) => left + right],
	["-", (left: number, right: number) => left - right],
	["*", (left: number, right: number) => left * right]
])

/** Whether a file is one of the paths: a directory and every file beneath it, or one file. */
const isAtAny = (filename: string, paths: ReadonlyArray<string>): boolean =>
	Arr.some(paths, (path) => {
		const directory = directoryOf(path)
		return (
			isFileAt(filename, path) ||
			Str.startsWith(`${directory}/`)(filename) ||
			Str.includes(`/${directory}/`)(filename)
		)
	})

/**
 * A linted file's path from the directory oxlint runs in (the repository's root or a package's), where test scope's
 * directories are read; a file outside it keeps its absolute path, and is read whole.
 */
const relativePathOf = (filename: string, cwd: string): string =>
	Str.startsWith(`${cwd}/`)(filename) ? Str.slice(cwd.length + 1)(filename) : filename

/** A path's segments with `.` and `..` resolved; a `..` above the start is kept. */
const normalized = (segments: ReadonlyArray<string>): ReadonlyArray<string> =>
	Arr.reduce(segments, [], (kept: ReadonlyArray<string>, segment): ReadonlyArray<string> => {
		if (segment === "." || segment === "") {
			return kept
		}
		return segment === ".." && Option.exists(Arr.last(kept), (last) => last !== "..")
			? Arr.dropRight(kept, 1)
			: Arr.append(kept, segment)
	})

/** A file in both coordinates the rule reads: from the directory oxlint runs in (test scope's) and absolute, or as
 * far as a module specifier's text tells (the options' case paths'). */
type Located = Readonly<{ relative: string; absolute: string }>

/** Whether a specifier is relative to its importer's directory: `.`, `..`, or beneath either. */
const isRelativeSpecifier = (specifier: string): boolean =>
	specifier === "." ||
	specifier === ".." ||
	Str.startsWith("./")(specifier) ||
	Str.startsWith("../")(specifier)

/**
 * The file a module specifier names, as far as its text tells: a relative specifier resolved against the importing
 * file's directory, in each coordinate; a subpath import (`#test/support/cases.ts`) as the path it spells past its
 * `#`, which is the directory the repositories' import maps name; a package's specifier as its subpath past the
 * package's name (`@scope/package/test/cases.ts` as `test/cases.ts`).
 */
const locatedOf = (importer: Located, specifier: string): Located => {
	const segments = Str.split("/")(specifier)
	if (isRelativeSpecifier(specifier)) {
		const against = (path: string): string =>
			Arr.join(normalized([...Arr.dropRight(Str.split("/")(path), 1), ...segments]), "/")
		return { relative: against(importer.relative), absolute: `/${against(importer.absolute)}` }
	}
	const named = Str.startsWith("#")(specifier)
		? Str.slice(1)(specifier)
		: Arr.join(Arr.drop(segments, Str.startsWith("@")(specifier) ? 2 : 1), "/")
	return { relative: named, absolute: named }
}

/** A property's name as written, when it is an identifier or a string. */
const propertyNameOf = (property: NodeOf<"Property">): Option.Option<string> => {
	if (property.computed) {
		return Option.none()
	}
	const { key } = property
	if (key.type === "Identifier") {
		return Option.some(key.name)
	}
	return key.type === "Literal" && typeof key.value === "string"
		? Option.some(key.value)
		: Option.none()
}

/** The name a member read reads, when its syntax tells: `o.name`, `o["name"]`, `o[0]`. */
const memberNameOf = (member: NodeOf<"MemberExpression">): Option.Option<string> => {
	const { property } = member
	if (!member.computed) {
		return property.type === "Identifier" ? Option.some(property.name) : Option.none()
	}
	if (property.type !== "Literal") {
		return Option.none()
	}
	return typeof property.value === "string" ||
		(typeof property.value === "number" && Number.isInteger(property.value))
		? Option.some(String(property.value))
		: Option.none()
}

/** The element an array literal holds at a place, when its syntax tells: no spread or hole before or at it. */
const elementAt = (list: NodeOf<"ArrayExpression">, name: string): Option.Option<AnyNode> => {
	const index = Number(name)
	if (!Number.isInteger(index) || index < 0 || String(index) !== name) {
		return Option.none()
	}
	const before = Arr.take(list.elements, index + 1)
	if (before.length <= index || Arr.some(before, (each) => each?.type === "SpreadElement")) {
		return Option.none()
	}
	return Option.fromNullishOr(list.elements[index])
}

/** The variable an identifier names where it stands: the nearest scope's of its name; none for a global. */
const resolve = (context: Context, identifier: NodeOf<"Identifier">): Option.Option<Variable> => {
	for (
		let scope: Scope | null = context.sourceCode.getScope(identifier);
		scope !== null;
		scope = scope.upper
	) {
		const found = scope.set.get(identifier.name)
		if (found !== undefined) {
			return Arr.isArrayNonEmpty(found.defs) ? Option.some(found) : Option.none()
		}
	}
	return Option.none()
}

const importedOf = (variable: Variable): Option.Option<Imported> =>
	Arr.findFirst(variable.defs, (definition): Option.Option<Imported> => {
		const { node, parent } = definition
		if (definition.type !== "ImportBinding" || parent?.type !== "ImportDeclaration") {
			return Option.none()
		}
		const module = parent.source.value
		if (node.type === "ImportNamespaceSpecifier") {
			return Option.some({ kind: "namespace", module })
		}
		if (node.type === "ImportDefaultSpecifier") {
			return Option.some({ kind: "default", module })
		}
		return node.type === "ImportSpecifier"
			? Option.some({
					kind: "named",
					module,
					name: node.imported.type === "Identifier" ? node.imported.name : node.imported.value
				})
			: Option.none()
	})

/** The export an import target names, by its module and its dotted name there (`property.explore`). */
const exportOf = (
	imported: Imported,
	members: ReadonlyArray<string>
): Option.Option<Readonly<{ module: string; name: string }>> => {
	switch (imported.kind) {
		case "namespace":
			return Arr.isReadonlyArrayNonEmpty(members)
				? Option.some({ module: imported.module, name: Arr.join(members, ".") })
				: Option.none()
		case "default":
			return Option.some({ module: imported.module, name: Arr.join(["default", ...members], ".") })
		case "named":
			return Option.some({
				module: imported.module,
				name: Arr.join([imported.name, ...members], ".")
			})
	}
}

/** An import target's identity: its module, the binding's kind or export, and the members read off it. */
const importKeyOf = (target: Extract<Target, { kind: "import" }>): string =>
	Arr.join(
		[
			target.imported.module,
			target.imported.kind === "named" ? `{${target.imported.name}}` : target.imported.kind,
			...target.members
		],
		" "
	)

const SUGGESTION =
	"Draw the space from a generator its bounds define, from a dictionary of the values the code branches on, or from a roster the source declares; a case list belongs nowhere."

/** What the rule says of each kind of case list, by the kind: the report's message id. */
const MESSAGES = {
	single: `This search's space is one value: its one case is an example, which a person chose and whose verdict a person wrote. ${SUGGESTION}`,
	members: `This search's space is {{where}}: a person chose every input, so the search replays examples. ${SUGGESTION}`,
	indices: `This search's space is the index of {{where}}: it exhausts a list a person chose, so the search replays examples. ${SUGGESTION}`,
	choice: `This search's space is a choice of {{arms}} options, each one value or a list of cases a person chose, so the search replays examples. ${SUGGESTION}`
} as const satisfies Readonly<Record<CaseList["kind"], string>>

/**
 * no-case-list: a search's space is never a list of cases. A test is an example when a person chose its inputs and
 * wrote its verdict, and a list of cases run through a search is one: the search only replays what the list holds. For
 * every call of a search the options name, the space its spec holds is refused when it is a case list:
 *
 * - `element` over a list of cases: an array literal of a test scope module, or of a file the options name as cases;
 *   held by a constant, or computed from one by a call (`nonEmpty(cases)`, `Arr.filter(cases, …)`, `cases.filter(…)`,
 *   `nonEmpty(...cases)`); an array literal of spreads alone writes nothing of its own, and one of a source module
 *   holds the lists it spreads; or a list imported, by name, by default or through a namespace import, from a module
 *   whose specifier names test scope (`#test/support/cases.ts`, `#chance.fixtures.ts`) or a file the options name as
 *   cases, and no dictionary;
 * - `constant`, one value, which is one case, and a range of one value, `int(n, n)`, its bounds' integers equal
 *   (`int(1_000, 1000)`, `int(lo, 0)` for `const lo = 0`) or its bounds one expression;
 * - a range whose bound is a list of cases' length (`int(0, xs.length - 1)`, through constants), which exhausts the
 *   list by its index;
 * - a generator that draws one value for each of another's (`map`, `span`, `drawn`, `sketched`) over a case list;
 * - a choice among generators (`oneOf`, `weighted`, `proportional`) whose every option is a case list, its weights,
 *   integers as written or held, aside; a choice of two or more options is reported as a choice.
 *
 * A space built from bounds (`int(0, 3)`, `array(g, { min, max })`), from a dictionary, or from a roster the source
 * declares is a generator and passes, as does a product of generators (`record`, `array`); a list handed to a
 * dictionary's mint is a vocabulary, and a dictionary door's exports are dictionaries. It reads syntax alone: a
 * search or a generator is the export the options name, imported by name, by default or through a namespace, and
 * reached through constants and members; and a name is followed through constants of this file (a destructuring one
 * by the place it binds), the properties of object literals (through their spreads) and the elements of array
 * literals, to what holds it, or to the specifier of the module it is imported from. A list a package or a source
 * module exports is its roster or dictionary, which passes. A file that imports no module of a search the options
 * name holds no call of one, and is not read further.
 */
export const noCaseList = withMessages(
	configured(Options, (context, options) => {
		const roles = rolesOf(options)
		const searchModules = new Set(Arr.map(options.searches, (search) => search.module))
		const callsASearch = Arr.some(
			context.sourceCode.ast.body,
			(statement) =>
				statement.type === "ImportDeclaration" && searchModules.has(statement.source.value)
		)
		if (!callsASearch) {
			return {}
		}
		const dictionaries = new Set(options.dictionaries)
		const file: Located = {
			relative: relativePathOf(context.filename, context.cwd),
			absolute: context.filename
		}
		/** Whether a file's own lists are lists of cases: a file of test scope, or one the options name as cases. */
		const isCaseFile = (located: Located): boolean =>
			isTestScope(located.relative) || isAtAny(located.absolute, options.cases)
		const ownListsAreCases = isCaseFile(file)
		/** Whether a module is one of the tests a list of cases is imported from: a case file, and no dictionary. */
		const isCaseModule = (module: string): boolean =>
			!dictionaries.has(module) && isCaseFile(locatedOf(file, module))
		/** What an expression is, its names followed; none on a cycle of constants. */
		const targetOf: (node: AnyNode) => Option.Option<Target> = memoized(Option.none(), (node) => {
			const opaque = Option.some<Target>({ kind: "expression", node })
			if (node.type === "Identifier") {
				return Option.match(resolve(context, node), {
					onNone: () => opaque,
					onSome: (variable) =>
						Option.match(importedOf(variable), {
							onSome: (imported) => Option.some({ kind: "import", imported, members: [] }),
							onNone: () =>
								Option.match(heldBy(variable), { onNone: () => opaque, onSome: targetOf })
						})
				})
			}
			if (node.type !== "MemberExpression") {
				return opaque
			}
			return Option.match(memberNameOf(node), {
				onNone: () => opaque,
				onSome: (name) =>
					Option.flatMap(targetOf(node.object), (object): Option.Option<Target> => {
						if (object.kind === "import") {
							return Option.some({ ...object, members: [...object.members, name] })
						}
						return Option.match(memberOf(object.node, name), {
							onNone: () => opaque,
							onSome: targetOf
						})
					})
			})
		})
		/** The value a literal holds under a name: an object literal's property, or an array literal's element. */
		const memberOf = (holder: AnyNode, name: string): Option.Option<AnyNode> => {
			if (holder.type === "ArrayExpression") {
				return elementAt(holder, name)
			}
			if (holder.type !== "ObjectExpression") {
				return Option.none()
			}
			const found = lookupOf(name)(holder)
			return found.kind === "found" ? Option.some(found.property.value) : Option.none()
		}
		const lookups = new Map<string, (node: AnyNode) => Lookup>()
		/** The property of an object literal of a name, the last written winning, through its spreads. */
		const lookupOf = (name: string): ((node: AnyNode) => Lookup) => {
			const known = lookups.get(name)
			if (known !== undefined) {
				return known
			}
			const lookup = memoized<Lookup>({ kind: "unknown" }, (node) => {
				if (node.type !== "ObjectExpression") {
					return { kind: "unknown" }
				}
				for (const entry of Arr.reverse(node.properties)) {
					const found = entryLookup(entry, name)
					if (found.kind !== "absent") {
						return found
					}
				}
				return { kind: "absent" }
			})
			lookups.set(name, lookup)
			return lookup
		}
		/** What one entry of an object literal tells of a name. */
		const entryLookup = (
			entry: NodeOf<"ObjectExpression">["properties"][number],
			name: string
		): Lookup => {
			if (entry.type === "SpreadElement") {
				return Option.match(targetOf(entry.argument), {
					onNone: () => ({ kind: "unknown" }),
					onSome: (spread) =>
						spread.kind === "expression" ? lookupOf(name)(spread.node) : { kind: "unknown" }
				})
			}
			return Option.match(propertyNameOf(entry), {
				onNone: () => (entry.computed ? { kind: "unknown" } : { kind: "absent" }),
				onSome: (key): Lookup => {
					if (key !== name) {
						return { kind: "absent" }
					}
					return entry.kind === "init" ? { kind: "found", property: entry } : { kind: "unknown" }
				}
			})
		}
		/** The value a constant of this file holds, at the place its declaration binds it. */
		const heldBy = (variable: Variable): Option.Option<AnyNode> =>
			Arr.findFirst(variable.defs, (definition) => {
				const declarator = definition.node
				const declaration = definition.parent
				return definition.type === "Variable" &&
					declarator.type === "VariableDeclarator" &&
					declaration?.type === "VariableDeclaration" &&
					declaration.kind === "const" &&
					declarator.init !== null
					? boundBy(declarator.id, declarator.init, definition.name)
					: Option.none()
			})
		/** The value a binding pattern binds a name to, the pattern read against what its value holds. */
		const boundBy = (pattern: AnyNode, value: AnyNode, name: AnyNode): Option.Option<AnyNode> => {
			if (pattern.type === "Identifier") {
				return pattern === name ? Option.some(value) : Option.none()
			}
			if (pattern.type === "AssignmentPattern") {
				return boundBy(pattern.left, value, name)
			}
			if (pattern.type === "ObjectPattern") {
				return Arr.findFirst([...pattern.properties], (property) =>
					property.type === "Property"
						? Option.flatMap(propertyNameOf(property), (key) =>
								Option.flatMap(heldAt(value, key), (held) => boundBy(property.value, held, name))
							)
						: Option.none()
				)
			}
			return pattern.type === "ArrayPattern"
				? Arr.findFirst([...pattern.elements], (element, index) =>
						element === null
							? Option.none()
							: Option.flatMap(heldAt(value, String(index)), (held) => boundBy(element, held, name))
					)
				: Option.none()
		}
		/** What a value holds under a name, through the names that hold it. */
		const heldAt = (value: AnyNode, name: string): Option.Option<AnyNode> =>
			Option.flatMap(targetOf(value), (target) =>
				target.kind === "expression" ? memberOf(target.node, name) : Option.none()
			)
		/** The role of the export a callee names, when the options name it. */
		const roleOf = (callee: AnyNode): Option.Option<Role> =>
			Option.flatMap(targetOf(callee), (target) =>
				target.kind === "import"
					? Option.flatMap(exportOf(target.imported, target.members), ({ module, name }) =>
							Option.fromUndefinedOr(roles.get(module)?.get(name))
						)
					: Option.none()
			)
		const isMint = (callee: AnyNode): boolean =>
			Option.exists(roleOf(callee), (role) => role.kind === "mint")
		/** Whether a target is a namespace import itself, an object of a module's exports and no list. */
		const isNamespace = (target: Option.Option<Target>): boolean =>
			Option.exists(
				target,
				(each) =>
					each.kind === "import" &&
					each.imported.kind === "namespace" &&
					!Arr.isReadonlyArrayNonEmpty(each.members)
			)
		/** Where the list of cases that an expression is, holds or is computed from is written. */
		const originOf: (node: AnyNode) => Option.Option<Origin> = memoized(Option.none(), (node) =>
			Option.flatMap(targetOf(node), (target): Option.Option<Origin> => {
				if (target.kind === "import") {
					return isCaseModule(target.imported.module)
						? Option.some({ kind: "imported", module: target.imported.module })
						: Option.none()
				}
				const held = target.node
				if (held.type === "ArrayExpression") {
					const written = Arr.some(
						held.elements,
						(element) => element !== null && element.type !== "SpreadElement"
					)
					return ownListsAreCases && written
						? Option.some({ kind: "written", list: held })
						: Arr.findFirst(held.elements, (element) =>
								element?.type === "SpreadElement" ? originOf(element.argument) : Option.none()
							)
				}
				if (held.type !== "CallExpression" || isMint(held.callee)) {
					return Option.none()
				}
				const callee = bare(held.callee)
				const receiver =
					callee.type === "MemberExpression" && !isNamespace(targetOf(callee.object))
						? [callee.object]
						: []
				return Arr.findFirst([...receiver, ...held.arguments], (argument) =>
					originOf(argument.type === "SpreadElement" ? argument.argument : argument)
				)
			})
		)
		/** The integer an expression is, when its syntax tells: a literal, through constants, signs, sums and products. */
		const integerOf: (node: AnyNode) => Option.Option<number> = memoized(Option.none(), (node) =>
			Option.flatMap(targetOf(node), (target): Option.Option<number> => {
				if (target.kind === "import") {
					return Option.none()
				}
				const held = target.node
				if (held.type === "Literal") {
					return typeof held.value === "number" && Number.isInteger(held.value)
						? Option.some(held.value)
						: Option.none()
				}
				if (held.type === "UnaryExpression") {
					return Option.flatMap(Option.fromUndefinedOr(SIGNS.get(held.operator)), (sign) =>
						Option.map(integerOf(held.argument), (value) => sign * value)
					)
				}
				return held.type === "BinaryExpression"
					? Option.flatMap(Option.fromUndefinedOr(ARITHMETIC.get(held.operator)), (operation) =>
							Option.flatMap(integerOf(held.left), (left) =>
								Option.map(integerOf(held.right), (right) => operation(left, right))
							)
						)
					: Option.none()
			})
		)
		/** The list of cases whose length a range's bound reads: `xs.length`, `xs.length - k` or `k + xs.length`, through
		 * constants. */
		const lengthOriginOf: (node: AnyNode) => Option.Option<Origin> = memoized(
			Option.none(),
			(node) =>
				Option.flatMap(targetOf(node), (target): Option.Option<Origin> => {
					if (target.kind === "import") {
						const list = Arr.dropRight(target.members, 1)
						return Option.contains(Arr.last(target.members), "length") &&
							(target.imported.kind !== "namespace" || Arr.isReadonlyArrayNonEmpty(list)) &&
							isCaseModule(target.imported.module)
							? Option.some({ kind: "imported", module: target.imported.module })
							: Option.none()
					}
					const held = target.node
					if (held.type === "BinaryExpression") {
						if (held.operator === "-") {
							return lengthOriginOf(held.left)
						}
						return held.operator === "+"
							? Option.orElse(lengthOriginOf(held.left), () => lengthOriginOf(held.right))
							: Option.none()
					}
					return held.type === "MemberExpression" && Option.contains(memberNameOf(held), "length")
						? originOf(held.object)
						: Option.none()
				})
		)
		/** Whether two targets are one value: one export of one module, or one expression as written. */
		const isSameTarget = (lo: Target, hi: Target): boolean => {
			switch (lo.kind) {
				case "import":
					return hi.kind === "import" && importKeyOf(lo) === importKeyOf(hi)
				case "expression":
					return (
						hi.kind === "expression" &&
						context.sourceCode.getText(lo.node) === context.sourceCode.getText(hi.node)
					)
			}
		}
		/** Whether a range's two bounds are one value: integers equal, or one target. */
		const isDegenerate = (lo: AnyNode, hi: AnyNode): boolean =>
			Option.match(Option.all([integerOf(lo), integerOf(hi)]), {
				onSome: ([low, high]) => low === high,
				onNone: () =>
					Option.exists(Option.all([targetOf(lo), targetOf(hi)]), ([low, high]) =>
						isSameTarget(low, high)
					)
			})
		/** The generators a choice offers: its arguments, through the lists and spreads that hold them, without the weights
		 * beside them (an integer as written or held); a function written in place is a generator of its own, and so an
		 * option that is no case list. */
		const optionsOf = (expressions: ReadonlyArray<AnyNode>): ReadonlyArray<AnyNode> =>
			Arr.flatMap(expressions, (expression) => {
				const option = expression.type === "SpreadElement" ? expression.argument : expression
				return Option.match(targetOf(option), {
					onNone: () => [],
					onSome: (target) => {
						if (target.kind === "import") {
							return [option]
						}
						const held = target.node
						if (held.type === "ArrayExpression") {
							return listedOptionsOf(held)
						}
						return isPrimitiveLiteral(held) || Option.isSome(integerOf(held)) ? [] : [held]
					}
				})
			})
		/** The generators an array literal of a choice offers, once an array literal. */
		const listedOptionsOf: (node: AnyNode) => ReadonlyArray<AnyNode> = memoized([], (node) =>
			node.type === "ArrayExpression"
				? optionsOf(Arr.filter(node.elements, (element) => element !== null))
				: []
		)
		/** Whether a space is a case list, and what makes it one. */
		const caseListOf: (node: AnyNode) => Option.Option<CaseList> = memoized(Option.none(), (node) =>
			Option.flatMap(targetOf(node), (target) =>
				target.kind === "expression" && target.node.type === "CallExpression"
					? callCaseListOf(target.node)
					: Option.none()
			)
		)
		/** Whether a generator's call is a case list. */
		const callCaseListOf = (call: NodeOf<"CallExpression">): Option.Option<CaseList> =>
			Option.flatMap(roleOf(call.callee), (role): Option.Option<CaseList> => {
				if (role.kind !== "generator") {
					return Option.none()
				}
				const [first, second] = call.arguments
				switch (role.draws) {
					case "list":
						return first === undefined
							? Option.none()
							: Option.map(originOf(first), (origin): CaseList => ({ kind: "members", origin }))
					case "value":
						return Option.some({ kind: "single" })
					case "range":
						if (first === undefined || second === undefined) {
							return Option.none()
						}
						return isDegenerate(first, second)
							? Option.some({ kind: "single" })
							: lengthOriginOf(second).pipe(
									Option.orElse(() => lengthOriginOf(first)),
									Option.map((origin): CaseList => ({ kind: "indices", origin }))
								)
					case "each":
						return Arr.findFirst(call.arguments, caseListOf)
					case "union":
						return Option.flatMap(
							Option.all(Arr.map(optionsOf(call.arguments), caseListOf)),
							(lists): Option.Option<CaseList> => {
								if (!Arr.isReadonlyArrayNonEmpty(lists)) {
									return Option.none()
								}
								return Arr.isReadonlyArrayNonEmpty(Arr.tailNonEmpty(lists))
									? Option.some({ kind: "choice", arms: lists })
									: Option.some(Arr.headNonEmpty(lists))
							}
						)
				}
			})
		/** A search call's space, where it holds it, and the node a report points at: the argument, or the spec's field. */
		const spaceOf = (
			call: NodeOf<"CallExpression">,
			holds: Holds
		): Option.Option<Readonly<{ at: AnyNode; space: AnyNode }>> => {
			switch (holds.kind) {
				case "argument":
					return Option.map(Option.fromUndefinedOr(call.arguments[holds.index]), (space) => ({
						at: space,
						space
					}))
				case "field":
					return Arr.head(call.arguments).pipe(
						Option.flatMap(targetOf),
						Option.flatMap(
							(
								spec
							): Option.Option<
								Readonly<{
									at: AnyNode
									space: AnyNode
								}>
							> => {
								if (spec.kind !== "expression") {
									return Option.none()
								}
								const found = lookupOf(holds.name)(spec.node)
								return found.kind === "found"
									? Option.some({ at: found.property, space: found.property.value })
									: Option.none()
							}
						)
					)
			}
		}
		const whereOf = (origin: Origin): string => {
			switch (origin.kind) {
				case "written":
					return `a list of cases written in the tests (line ${String(origin.list.loc.start.line)})`
				case "imported":
					return `a list of cases that ${origin.module}, a module of the tests, exports`
			}
		}
		/** What a report of a case list says beside its message: where its list is, or how many options its choice has. */
		const dataOf = (list: CaseList): Readonly<Record<string, string>> => {
			switch (list.kind) {
				case "single":
					return {}
				case "members":
				case "indices":
					return { where: whereOf(list.origin) }
				case "choice":
					return { arms: String(list.arms.length) }
			}
		}
		return {
			CallExpression: (node) => {
				const found = roleOf(node.callee).pipe(
					Option.flatMap((role) =>
						role.kind === "search" ? spaceOf(node, role.space) : Option.none()
					),
					Option.flatMap(({ at, space }) => Option.map(caseListOf(space), (list) => ({ at, list })))
				)
				if (Option.isSome(found)) {
					context.report({
						node: found.value.at,
						messageId: found.value.list.kind,
						data: dataOf(found.value.list)
					})
				}
			}
		}
	}),
	MESSAGES
)
