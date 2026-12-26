/**
 * Per-case resources, isolated by construction: no case ever shares a mutable database or directory with another. What
 * is shared is immutable (a Template, built once per cluster member and never changed after); what a case gets is its
 * own (a clone, a scratch directory). A program outside any property (a campaign, a script) opens them as a case does,
 * through Resources.layer.
 */
export { type Collected, collect } from "#resources/collect.ts"
export {
	DatabasePrefix,
	type DatabaseName,
	type Held,
	databaseDropped,
	PgCluster,
	pgClusterLayer,
	type PgClusterSpec,
	type PgMember,
	type PgSession,
	type SessionsAtDrop,
	type Statements
} from "#resources/cluster.ts"
export {
	Database,
	type DatabaseNeed,
	rowsEmptied,
	type TemplateDatabase
} from "#resources/database.ts"
export { Resources, type ResourcesSpec } from "#resources/layer.ts"
export { templateKeyOf } from "#resources/names.ts"
export { cachedScratch, Scratch, type ScratchDir } from "#resources/scratch.ts"
export {
	type Content,
	DatabaseTemplate,
	declaresTemplate,
	type Opened,
	type Origin,
	Template
} from "#resources/template.ts"
