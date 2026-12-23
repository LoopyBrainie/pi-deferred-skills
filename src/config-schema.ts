import { PIN_VALUES, type Config, type RenderMode } from "./types.ts";

/** Default configuration, also the fallback for missing or invalid values. */
export const DEFAULT_CONFIG: Config = {
	version: 1,
	enabled: true,
	renderMode: "separate",
	defaultSkillCount: 8,
	protectionDays: 7,
	halfLifeDays: 30,
	triggerThreshold: 0.6,
	maxSearchResults: 3,
	maxSearchResultsHardLimit: 8,
	queryMaxChars: 2000,
	newSkillDefaultPin: null,
	updateFullSkillCount: 3,
	semanticEnabled: true,
	modelDir: null,
	semanticThreshold: 0.6,
};

/** Values accepted by the `renderMode` setting. */
export const RENDER_MODE_VALUES: readonly RenderMode[] = ["separate", "takeover"];

/** Every user-settable config field. `version` is managed by the file format. */
export type SettingKey = Exclude<keyof Config, "version">;

/** A partial patch restricted to settable fields. */
export type ConfigPatch = Partial<
	Record<SettingKey, Exclude<Config[SettingKey], undefined>>
>;

export type SettingKind = "boolean" | "enum" | "number" | "path";

export interface SettingDefinition {
	key: SettingKey;
	kind: SettingKind;
	values?: readonly string[];
	integer: boolean;
	min?: number;
	max?: number;
	nullable: boolean;
	default: Config[SettingKey];
	label: string;
	description: string;
}

function define(
	definition: Omit<SettingDefinition, "label" | "default">,
): SettingDefinition {
	return {
		...definition,
		label: definition.key,
		default: DEFAULT_CONFIG[definition.key],
	};
}

/** Flat, ordered metadata for all 14 settable config fields. */
export const SETTING_DEFINITIONS: readonly SettingDefinition[] = [
	define({
		key: "enabled",
		kind: "boolean",
		integer: false,
		nullable: false,
		description: "Master switch; when false the extension changes nothing. Default: true.",
	}),
	define({
		key: "renderMode",
		kind: "enum",
		values: RENDER_MODE_VALUES,
		integer: false,
		nullable: false,
		description:
			"How the deferred list is delivered: separate adds a namespaced section, takeover merges into pi's skills block. Values: separate, takeover. Default: separate.",
	}),
	define({
		key: "defaultSkillCount",
		kind: "number",
		integer: true,
		min: 0,
		nullable: false,
		description:
			"How many skills keep their full description (explicit default pins are always kept). Integer >= 0. Default: 8.",
	}),
	define({
		key: "protectionDays",
		kind: "number",
		integer: true,
		min: 1,
		nullable: false,
		description: "Days a never-used skill is protected from being buried. Integer >= 1. Default: 7.",
	}),
	define({
		key: "halfLifeDays",
		kind: "number",
		integer: true,
		min: 1,
		nullable: false,
		description: "Half-life of the usage decay, in days. Integer >= 1. Default: 30.",
	}),
	define({
		key: "newSkillDefaultPin",
		kind: "enum",
		values: PIN_VALUES,
		integer: false,
		nullable: true,
		description:
			"Default pin for newly discovered skills. Values: auto, default, deferred. Default: (unset).",
	}),
	define({
		key: "updateFullSkillCount",
		kind: "number",
		integer: true,
		min: 0,
		nullable: false,
		description:
			"Maximum full descriptions per availability update; 0 sends name-only entries only. Integer >= 0. Default: 3.",
	}),
	define({
		key: "triggerThreshold",
		kind: "number",
		integer: false,
		min: 0,
		max: 1,
		nullable: false,
		description: "Minimum relevance score for a search hit. Number in [0, 1]. Default: 0.6.",
	}),
	define({
		key: "maxSearchResults",
		kind: "number",
		integer: true,
		min: 1,
		nullable: false,
		description:
			"Default number of search hits. Integer >= 1, at most maxSearchResultsHardLimit. Default: 3.",
	}),
	define({
		key: "maxSearchResultsHardLimit",
		kind: "number",
		integer: true,
		min: 1,
		nullable: false,
		description: "Hard cap for the number of search hits. Integer >= 1. Default: 8.",
	}),
	define({
		key: "queryMaxChars",
		kind: "number",
		integer: true,
		min: 1,
		nullable: false,
		description:
			"Maximum number of characters taken from a search query. Integer >= 1. Default: 2000.",
	}),
	define({
		key: "semanticEnabled",
		kind: "boolean",
		integer: false,
		nullable: false,
		description: "Enable the optional semantic supplement. Boolean. Default: true.",
	}),
	define({
		key: "semanticThreshold",
		kind: "number",
		integer: false,
		min: 0,
		max: 1,
		nullable: false,
		description:
			"Minimum semantic top-1 similarity for a semantic supplement. Number in [0, 1]. Default: 0.6.",
	}),
	define({
		key: "modelDir",
		kind: "path",
		integer: false,
		nullable: true,
		description:
			"Explicit model directory; empty or null uses the optional model package. Default: (default).",
	}),
];

/** Look up a definition by key without trusting the input type. */
export function settingDefinitionOf(key: string): SettingDefinition | undefined {
	return SETTING_DEFINITIONS.find((definition) => definition.key === key);
}