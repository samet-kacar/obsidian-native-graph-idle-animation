import { App, Plugin, PluginSettingTab, SettingDefinitionItem, WorkspaceLeaf } from "obsidian";

/**
 * Intensity presets expressed as maximum displacement in Obsidian graph world coordinates.
 * Typical graphs are viewed at scale ~0.4–1.2, so "medium" (5.8) is gently visible during normal observation,
 * while even "ultra-high" (19.0) preserves overall cluster structure and avoids chaotic scattering.
 */
type IntensityPreset =
	| "ultra-low"
	| "very-low"
	| "low"
	| "medium"
	| "high"
	| "very-high"
	| "ultra-high";

/**
 * Speed presets expressed as base angular velocity (radians per second).
 */
type SpeedPreset =
	| "ultra-slow"
	| "very-slow"
	| "slow"
	| "moderate"
	| "fast"
	| "very-fast"
	| "ultra-fast";

type ResumeTransition = "smooth" | "instant";

interface GraphIdleAnimationSettings {
	enabled: boolean;
	intensity: IntensityPreset;
	speed: SpeedPreset;
	idleDelayMs: number;
	pauseDuringInteraction: boolean;
	pauseHoveredNode: boolean;
	resumeTransition: ResumeTransition;
	respectReducedMotion: boolean;
	/** Internal schema version used for one-time migrations. */
	settingsVersion: number;
}

const CURRENT_SETTINGS_VERSION = 2;

const DEFAULT_SETTINGS: GraphIdleAnimationSettings = {
	enabled: true,
	intensity: "medium",
	speed: "moderate",
	idleDelayMs: 2000,
	pauseDuringInteraction: false,
	pauseHoveredNode: true,
	resumeTransition: "smooth",
	respectReducedMotion: true,
	settingsVersion: CURRENT_SETTINGS_VERSION,
};

const INTENSITY_AMPLITUDE: Record<IntensityPreset, number> = {
	"ultra-low": 0.9,
	"very-low": 1.8,
	"low": 3.4,
	"medium": 5.8,
	"high": 9.0,
	"very-high": 17.0,
	"ultra-high": 28.0,
};

const SPEED_FREQUENCY: Record<SpeedPreset, number> = {
	"ultra-slow": 0.16,
	"very-slow": 0.30,
	"slow": 0.50,
	"moderate": 0.85,
	"fast": 1.35,
	"very-fast": 2.05,
	"ultra-fast": 3.00,
};

const SMOOTH_RESUME_DURATION_MS = 1800;
const HOVER_RESUME_DURATION_MS = 420;
const MIN_IDLE_DELAY_MS = 500;
const MAX_IDLE_DELAY_MS = 10000;
const MAX_FRAME_DT_SEC = 0.1;
const EPSILON = 1e-4;
const TWO_PI = Math.PI * 2;
const GRAPH_VIEW_TYPES = ["graph", "localgraph"] as const;

/**
 * Minimal structural typing for Obsidian's undocumented internal GraphNode.
 * Verified against Obsidian 1.16.2 (`Uf` / `MG` classes in app.js).
 */
interface InternalGraphNode {
	id: string;
	x: number;
	y: number;
	fx?: number | null;
	fy?: number | null;
}

/**
 * Minimal structural typing for Obsidian's undocumented internal workerResults payload.
 * Supports both ArrayBuffer mode (cleared to null after consumption) and SharedArrayBuffer mode
 * (where the last 4 bytes hold a monotonically incrementing Uint32 version counter).
 */
interface InternalWorkerResults {
	id: string[];
	buffer: ArrayBuffer | SharedArrayBuffer;
	v?: number;
}

/**
 * Minimal structural typing for Obsidian's undocumented internal GraphRenderer (`Uf`).
 * Every accessed property is defensively verified at runtime before use.
 */
interface InternalGraphRenderer {
	nodes: InternalGraphNode[];
	links: unknown[];
	containerEl: HTMLElement;
	px?: unknown;
	destroyed?: boolean;
	dragNode?: InternalGraphNode | null;
	highlightNode?: InternalGraphNode | null;
	getHighlightNode?: () => InternalGraphNode | null;
	panning?: boolean;
	keyboardActions?: Record<string, boolean>;
	workerResults?: InternalWorkerResults | null;
	idleFrames?: number;
	changed: () => void;
}

interface InternalGraphView {
	renderer?: unknown;
	contentEl: HTMLElement;
	getViewType: () => string;
}

interface NodeAnchor {
	baseX: number;
	baseY: number;
	lastAppliedX: number;
	lastAppliedY: number;
	/** Whether the node is currently locked at its hovered position. */
	isHovered: boolean;
	/** Exact rendered position captured when hover started (never drifts back to base). */
	hoverX: number;
	hoverY: number;
	/** Position captured when hover ended for a jump-free blend back into the ongoing animation. */
	releaseX: number;
	releaseY: number;
	/** Release blend progress in [0, 1] (1 = fully rejoined ongoing animated path). */
	releaseProgress: number;
	seed1: number;
	seed2: number;
	seed3: number;
	seed4: number;
	freqScaleX: number;
	freqScaleY: number;
}

/**
 * Validates and migrates persisted settings safely without discarding valid user preferences.
 * Performs a one-time migration for pre-v1.1.1 configs (missing `settingsVersion` or `< 2`)
 * so upgraded installations receive the new `pauseDuringInteraction: false` default once,
 * while preserving every other preference and allowing future manual toggles to stick.
 */
function normalizeSettings(raw: Partial<GraphIdleAnimationSettings> | null | undefined): {
	settings: GraphIdleAnimationSettings;
	migrated: boolean;
} {
	if (!raw || typeof raw !== "object") {
		return { settings: { ...DEFAULT_SETTINGS }, migrated: false };
	}

	const rawVersion =
		typeof raw.settingsVersion === "number" && Number.isFinite(raw.settingsVersion)
			? raw.settingsVersion
			: 0;
	const needsV2Migration = rawVersion < CURRENT_SETTINGS_VERSION;

	const intensity: IntensityPreset =
		typeof raw.intensity === "string" && raw.intensity in INTENSITY_AMPLITUDE
			? raw.intensity
			: DEFAULT_SETTINGS.intensity;

	const speed: SpeedPreset =
		typeof raw.speed === "string" && raw.speed in SPEED_FREQUENCY
			? raw.speed
			: DEFAULT_SETTINGS.speed;

	const idleDelayMs =
		typeof raw.idleDelayMs === "number" && Number.isFinite(raw.idleDelayMs)
			? Math.min(MAX_IDLE_DELAY_MS, Math.max(MIN_IDLE_DELAY_MS, raw.idleDelayMs))
			: DEFAULT_SETTINGS.idleDelayMs;

	const resumeTransition: ResumeTransition =
		raw.resumeTransition === "smooth" || raw.resumeTransition === "instant"
			? raw.resumeTransition
			: DEFAULT_SETTINGS.resumeTransition;

	const pauseDuringInteraction = needsV2Migration
		? false
		: typeof raw.pauseDuringInteraction === "boolean"
			? raw.pauseDuringInteraction
			: DEFAULT_SETTINGS.pauseDuringInteraction;

	return {
		settings: {
			enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_SETTINGS.enabled,
			intensity,
			speed,
			idleDelayMs,
			pauseDuringInteraction,
			pauseHoveredNode:
				typeof raw.pauseHoveredNode === "boolean"
					? raw.pauseHoveredNode
					: DEFAULT_SETTINGS.pauseHoveredNode,
			resumeTransition,
			respectReducedMotion:
				typeof raw.respectReducedMotion === "boolean"
					? raw.respectReducedMotion
					: DEFAULT_SETTINGS.respectReducedMotion,
			settingsVersion: CURRENT_SETTINGS_VERSION,
		},
		migrated: needsV2Migration,
	};
}

/**
 * Fast deterministic FNV-1a 32-bit string hash for stable per-node phase seeds.
 */
function hashString(str: string): number {
	let h = 2166136261 >>> 0;
	for (let i = 0; i < str.length; i++) {
		h ^= str.charCodeAt(i);
		h = Math.imul(h, 16777619) >>> 0;
	}
	return h >>> 0;
}

/**
 * Creates a deterministic pseudo-random value in [0, 1) from a 32-bit integer seed.
 */
function seededUnit(seed: number): number {
	let x = (seed ^ 0x9e3779b9) >>> 0;
	x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
	x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
	x = (x ^ (x >>> 16)) >>> 0;
	return x / 4294967296;
}

/**
 * Checks whether an arbitrary view's `renderer` exposes the internal shape we require.
 * Fails closed so future Obsidian updates or custom graph views never throw uncaught errors.
 */
function isCompatibleRenderer(candidate: unknown): candidate is InternalGraphRenderer {
	if (!candidate || typeof candidate !== "object") return false;
	const r = candidate as Record<string, unknown>;
	return (
		Array.isArray(r.nodes) &&
		Array.isArray(r.links) &&
		typeof r.changed === "function" &&
		r.containerEl instanceof HTMLElement &&
		r.destroyed !== true
	);
}

/**
 * Reads the SharedArrayBuffer frame version counter (if present) to detect worker updates
 * without modifying or polling the Web Worker itself.
 */
function readWorkerVersion(results: InternalWorkerResults | null | undefined): number | null {
	if (!results || !results.buffer) return null;
	if (typeof SharedArrayBuffer !== "undefined" && results.buffer instanceof SharedArrayBuffer) {
		if (results.buffer.byteLength >= 4) {
			const view = new Uint32Array(results.buffer, results.buffer.byteLength - 4, 1);
			return view[0];
		}
	}
	return null;
}

/**
 * Smooth cubic ease-in-out for gentle resume/pause and hover transitions.
 */
function smoothStep(t: number): number {
	const c = Math.max(0, Math.min(1, t));
	return c * c * (3 - 2 * c);
}

/**
 * Manages idle animation state, base-position anchors, per-node hover easing,
 * and optional global interaction listeners for a single native Obsidian Graph View.
 */
class GraphViewController {
	readonly renderer: InternalGraphRenderer;
	readonly containerEl: HTMLElement;

	private anchors = new Map<string, NodeAnchor>();
	private lastInteractionMs: number;
	private resumeStartMs: number | null = null;
	private envelope = 0;
	private hasAppliedOffset = false;
	private lastWorkerVersion: number | null = null;
	private readonly onActivityBound: () => void;
	private readonly onStrongActivityBound: () => void;
	private readonly abortController = new AbortController();
	private disposed = false;

	constructor(
		renderer: InternalGraphRenderer,
		containerEl: HTMLElement,
		private readonly onWake: () => void,
		private readonly getSettings: () => GraphIdleAnimationSettings,
		now: number
	) {
		this.renderer = renderer;
		this.containerEl = containerEl;
		this.lastInteractionMs = now;
		this.lastWorkerVersion = readWorkerVersion(renderer.workerResults);

		this.onActivityBound = () => this.recordInteraction(false);
		this.onStrongActivityBound = () => this.recordInteraction(true);

		this.attachListeners();
	}

	private attachListeners(): void {
		const opts: AddEventListenerOptions = {
			passive: true,
			capture: true,
			signal: this.abortController.signal,
		};

		this.containerEl.addEventListener("pointermove", this.onActivityBound, opts);
		this.containerEl.addEventListener("pointerdown", this.onStrongActivityBound, opts);
		this.containerEl.addEventListener("mousedown", this.onStrongActivityBound, opts);
		this.containerEl.addEventListener("wheel", this.onStrongActivityBound, opts);
		this.containerEl.addEventListener("touchstart", this.onStrongActivityBound, opts);
		this.containerEl.addEventListener("touchmove", this.onStrongActivityBound, opts);
		this.containerEl.addEventListener("keydown", this.onStrongActivityBound, opts);
	}

	/**
	 * Records user interaction. Only pauses globally when `pauseDuringInteraction` is enabled.
	 */
	private recordInteraction(immediateRestore: boolean): void {
		if (this.disposed) return;
		if (!this.getSettings().pauseDuringInteraction) return;

		this.lastInteractionMs = performance.now();
		this.resumeStartMs = null;

		if (immediateRestore && this.hasAppliedOffset) {
			this.restoreAnchors();
			this.anchors.clear();
		}
		this.onWake();
	}

	isVisible(): boolean {
		if (this.disposed || this.renderer.destroyed) return false;
		if (!this.containerEl.isConnected) return false;
		if (this.containerEl.clientWidth === 0 || this.containerEl.clientHeight === 0) return false;
		return true;
	}

	/**
	 * Returns the currently hovered node ID using Obsidian's native GraphRenderer hit-testing state.
	 * Uses `highlightNode` directly so dragging (`dragNode`) is handled separately.
	 */
	private getHoveredNodeId(): string | null {
		const r = this.renderer;
		const hovered = r.highlightNode;
		if (hovered && typeof hovered.id === "string") {
			return hovered.id;
		}
		return null;
	}

	/**
	 * Detects whether Obsidian's native simulation worker is updating positions
	 * or whether the user is actively dragging a node.
	 * Panning/zooming only count as global pauses when `pauseDuringInteraction` is enabled.
	 */
	private isNativeBlockingMotionActive(pauseDuringInteraction: boolean): boolean {
		const r = this.renderer;
		if (!r.px) return true;
		if (r.dragNode) return true;

		if (pauseDuringInteraction) {
			if (r.panning) return true;
			const keys = r.keyboardActions;
			if (keys && (keys.up || keys.down || keys.left || keys.right || keys.zoomin || keys.zoomout)) {
				return true;
			}
		}

		const wr = r.workerResults;
		if (wr) {
			const ver = readWorkerVersion(wr);
			if (ver === null) {
				// Non-shared ArrayBuffer pending consumption means the simulation just emitted new positions.
				return true;
			}
			if (wr.v !== undefined && ver !== wr.v) {
				this.lastWorkerVersion = ver;
				return true;
			}
			if (this.lastWorkerVersion !== null && ver !== this.lastWorkerVersion) {
				this.lastWorkerVersion = ver;
				return true;
			}
			this.lastWorkerVersion = ver;
		}

		return false;
	}

	/**
	 * Advances the animation by one frame using a continuously integrated `phaseTime`.
	 * Returns the number of milliseconds until the next desired wake-up:
	 * - `0` means continue on the next `requestAnimationFrame`
	 * - `> 0` means sleep for that many ms (0% CPU) before checking again
	 */
	step(now: number, dtMs: number, phaseTime: number, settings: GraphIdleAnimationSettings): number {
		if (!this.isVisible()) {
			if (this.hasAppliedOffset) {
				this.restoreAnchors();
			}
			this.anchors.clear();
			this.resumeStartMs = null;
			return 500;
		}

		if (this.isNativeBlockingMotionActive(settings.pauseDuringInteraction)) {
			this.lastInteractionMs = now;
			this.resumeStartMs = null;
			if (this.hasAppliedOffset) {
				// Drop stale anchors without overwriting positions written by native drag or worker.
				this.anchors.clear();
				this.envelope = 0;
				this.hasAppliedOffset = false;
			}
			return Math.max(100, Math.min(settings.idleDelayMs, 250));
		}

		if (settings.pauseDuringInteraction) {
			const idleMs = now - this.lastInteractionMs;
			if (idleMs < settings.idleDelayMs) {
				this.resumeStartMs = null;
				if (this.hasAppliedOffset) {
					this.restoreAnchors();
					this.anchors.clear();
				}
				return Math.max(50, settings.idleDelayMs - idleMs);
			}
		}

		// Compute smooth global resume envelope factor in [0, 1].
		if (settings.resumeTransition === "instant") {
			this.envelope = 1;
		} else {
			if (this.resumeStartMs === null) {
				this.resumeStartMs = now;
			}
			const progress = (now - this.resumeStartMs) / SMOOTH_RESUME_DURATION_MS;
			this.envelope = smoothStep(progress);
		}

		const nodes = this.renderer.nodes;
		if (nodes.length === 0) {
			this.anchors.clear();
			this.hasAppliedOffset = false;
			return 500;
		}

		const amplitude = INTENSITY_AMPLITUDE[settings.intensity];
		const env = this.envelope;
		const hoveredId = settings.pauseHoveredNode ? this.getHoveredNodeId() : null;
		const resumeStep = dtMs / HOVER_RESUME_DURATION_MS;

		let externalChangeDetected = false;
		let appliedAny = false;

		for (let i = 0; i < nodes.length; i++) {
			const node = nodes[i];
			if (!node || typeof node.x !== "number" || typeof node.y !== "number") continue;
			if (!Number.isFinite(node.x) || !Number.isFinite(node.y)) continue;

			// Skip pinned/dragged nodes so native dragging always has priority.
			if (node.fx != null || node.fy != null) {
				this.anchors.delete(node.id);
				continue;
			}

			let anchor = this.anchors.get(node.id);
			if (!anchor) {
				const h = hashString(node.id);
				const startsHovered = hoveredId !== null && node.id === hoveredId;
				anchor = {
					baseX: node.x,
					baseY: node.y,
					lastAppliedX: node.x,
					lastAppliedY: node.y,
					isHovered: startsHovered,
					hoverX: node.x,
					hoverY: node.y,
					releaseX: node.x,
					releaseY: node.y,
					releaseProgress: 1,
					seed1: seededUnit(h) * TWO_PI,
					seed2: seededUnit(h + 1) * TWO_PI,
					seed3: seededUnit(h + 2) * TWO_PI,
					seed4: seededUnit(h + 3) * TWO_PI,
					freqScaleX: 0.78 + seededUnit(h + 4) * 0.44,
					freqScaleY: 0.78 + seededUnit(h + 5) * 0.44,
				};
				this.anchors.set(node.id, anchor);
			} else {
				// If Obsidian moved this node externally since our last write, re-anchor without fighting it.
				if (
					Math.abs(node.x - anchor.lastAppliedX) > EPSILON ||
					Math.abs(node.y - anchor.lastAppliedY) > EPSILON
				) {
					anchor.baseX = node.x;
					anchor.baseY = node.y;
					anchor.lastAppliedX = node.x;
					anchor.lastAppliedY = node.y;
					anchor.hoverX = node.x;
					anchor.hoverY = node.y;
					anchor.releaseX = node.x;
					anchor.releaseY = node.y;
					anchor.releaseProgress = 1;
					externalChangeDetected = true;
					continue;
				}
			}

			const isCurrentlyHovered = hoveredId !== null && node.id === hoveredId;
			let nx: number;
			let ny: number;

			if (isCurrentlyHovered) {
				// Lock immediately at the node's actual current rendered position (never drift back to base).
				if (!anchor.isHovered) {
					anchor.isHovered = true;
					anchor.hoverX = node.x;
					anchor.hoverY = node.y;
					anchor.releaseProgress = 1;
				}
				nx = anchor.hoverX;
				ny = anchor.hoverY;
			} else {
				// If hover was just released, capture the locked position for a jump-free smooth blend back.
				if (anchor.isHovered) {
					anchor.isHovered = false;
					anchor.releaseX = anchor.hoverX;
					anchor.releaseY = anchor.hoverY;
					anchor.releaseProgress = 0;
				}

				// Subtle spatial phase term keeps neighboring cluster nodes moving gently together.
				const spatial = (anchor.baseX + anchor.baseY) * 0.0018;
				const phaseX = anchor.seed1 + spatial + phaseTime * anchor.freqScaleX;
				const phaseY = anchor.seed2 - spatial * 0.8 + phaseTime * anchor.freqScaleY;

				// Dual-harmonic wave for smooth, organic, non-robotic breathing motion.
				const ox = Math.sin(phaseX) * 0.68 + Math.sin(phaseX * 1.71 + anchor.seed3) * 0.32;
				const oy = Math.cos(phaseY) * 0.68 + Math.cos(phaseY * 1.43 + anchor.seed4) * 0.32;

				const targetX = anchor.baseX + ox * amplitude * env;
				const targetY = anchor.baseY + oy * amplitude * env;

				if (anchor.releaseProgress < 1) {
					anchor.releaseProgress = Math.min(1, anchor.releaseProgress + resumeStep);
					const blend = smoothStep(anchor.releaseProgress);
					nx = anchor.releaseX + (targetX - anchor.releaseX) * blend;
					ny = anchor.releaseY + (targetY - anchor.releaseY) * blend;
				} else {
					nx = targetX;
					ny = targetY;
				}
			}

			node.x = nx;
			node.y = ny;
			anchor.lastAppliedX = nx;
			anchor.lastAppliedY = ny;
			appliedAny = true;
		}

		// Clean up anchors for removed nodes if node count shrank.
		if (this.anchors.size > nodes.length + 16) {
			const liveIds = new Set<string>();
			for (let i = 0; i < nodes.length; i++) {
				liveIds.add(nodes[i].id);
			}
			for (const id of this.anchors.keys()) {
				if (!liveIds.has(id)) {
					this.anchors.delete(id);
				}
			}
		}

		if (externalChangeDetected && settings.pauseDuringInteraction) {
			this.lastInteractionMs = now;
			this.resumeStartMs = null;
		}

		if (appliedAny) {
			this.hasAppliedOffset = true;
			this.renderer.changed();
		}

		return 0;
	}

	/**
	 * Restores every tracked node to its exact original anchor position
	 * (only if the node was not moved externally) and requests a single native re-render.
	 */
	restoreAnchors(): void {
		if (!this.hasAppliedOffset) return;
		this.hasAppliedOffset = false;
		this.envelope = 0;

		if (this.renderer.destroyed) return;

		const nodes = this.renderer.nodes;
		let restoredAny = false;
		for (let i = 0; i < nodes.length; i++) {
			const node = nodes[i];
			const anchor = this.anchors.get(node.id);
			if (!anchor) continue;
			if (
				Math.abs(node.x - anchor.lastAppliedX) <= EPSILON &&
				Math.abs(node.y - anchor.lastAppliedY) <= EPSILON
			) {
				node.x = anchor.baseX;
				node.y = anchor.baseY;
				anchor.lastAppliedX = anchor.baseX;
				anchor.lastAppliedY = anchor.baseY;
				anchor.isHovered = false;
				anchor.hoverX = anchor.baseX;
				anchor.hoverY = anchor.baseY;
				anchor.releaseX = anchor.baseX;
				anchor.releaseY = anchor.baseY;
				anchor.releaseProgress = 1;
				restoredAny = true;
			}
		}

		if (restoredAny) {
			this.renderer.changed();
		}
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.abortController.abort();
		this.restoreAnchors();
		this.anchors.clear();
	}
}

export default class NativeGraphIdleAnimationPlugin extends Plugin {
	settings: GraphIdleAnimationSettings = { ...DEFAULT_SETTINGS };

	private controllers = new Map<WorkspaceLeaf, GraphViewController>();
	private warnedRenderers = new WeakSet<object>();
	private rafId: number | null = null;
	private wakeTimerId: number | null = null;
	private lastTickMs: number | null = null;
	private phaseTime = 0;
	private reducedMotionQuery: MediaQueryList | null = null;
	private readonly onVisibilityBound = () => this.scheduleLoop();
	private readonly onReducedMotionBound = () => this.onRuntimeStateChanged();

	async onload(): Promise<void> {
		await this.loadSettings();

		if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
			this.reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
			this.reducedMotionQuery.addEventListener("change", this.onReducedMotionBound);
		}

		document.addEventListener("visibilitychange", this.onVisibilityBound);

		this.addSettingTab(new GraphIdleAnimationSettingTab(this.app, this));

		this.addCommand({
			id: "toggle-idle-animation",
			name: "Toggle idle animation",
			callback: async () => {
				this.settings.enabled = !this.settings.enabled;
				await this.saveSettings();
				this.onRuntimeStateChanged();
			},
		});

		this.registerEvent(this.app.workspace.on("layout-change", () => this.syncLeaves()));
		this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.syncLeaves()));

		this.app.workspace.onLayoutReady(() => {
			this.syncLeaves();
		});
	}

	onunload(): void {
		this.stopLoop();
		document.removeEventListener("visibilitychange", this.onVisibilityBound);

		if (this.reducedMotionQuery) {
			this.reducedMotionQuery.removeEventListener("change", this.onReducedMotionBound);
			this.reducedMotionQuery = null;
		}

		for (const controller of this.controllers.values()) {
			controller.dispose();
		}
		this.controllers.clear();
	}

	async loadSettings(): Promise<void> {
		const loaded = (await this.loadData()) as Partial<GraphIdleAnimationSettings> | null;
		const { settings, migrated } = normalizeSettings(loaded);
		this.settings = settings;
		if (migrated) {
			await this.saveSettings();
		}
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	onRuntimeStateChanged(): void {
		if (!this.isAnimationAllowed()) {
			this.stopLoop();
			for (const controller of this.controllers.values()) {
				controller.restoreAnchors();
			}
			return;
		}
		this.syncLeaves();
		this.scheduleLoop();
	}

	private isAnimationAllowed(): boolean {
		if (!this.settings.enabled) return false;
		if (this.settings.respectReducedMotion && this.reducedMotionQuery?.matches) {
			return false;
		}
		if (document.visibilityState === "hidden") return false;
		return true;
	}

	/**
	 * Reconciles active `graph` and `localgraph` workspace leaves with our controller map.
	 * Deferred leaves (Obsidian 1.7.2+) are skipped until the user opens them.
	 */
	private syncLeaves(): void {
		const activeLeaves = new Set<WorkspaceLeaf>();
		const now = performance.now();
		const getSettings = () => this.settings;

		for (const viewType of GRAPH_VIEW_TYPES) {
			const leaves = this.app.workspace.getLeavesOfType(viewType);
			for (const leaf of leaves) {
				if ((leaf as unknown as { isDeferred?: boolean }).isDeferred) continue;
				const view = leaf.view as unknown as InternalGraphView | undefined;
				if (!view || typeof view.getViewType !== "function") continue;

				const rendererCandidate = view.renderer;
				if (!isCompatibleRenderer(rendererCandidate)) {
					if (view && !this.warnedRenderers.has(view)) {
						this.warnedRenderers.add(view);
						console.warn(
							"[Native Graph Idle Animation] Native GraphRenderer structure was not found or is incompatible on view:",
							view.getViewType()
						);
					}
					continue;
				}

				activeLeaves.add(leaf);
				const existing = this.controllers.get(leaf);
				if (existing) {
					if (existing.renderer !== rendererCandidate) {
						existing.dispose();
						this.controllers.set(
							leaf,
							new GraphViewController(
								rendererCandidate,
								view.contentEl,
								() => this.scheduleLoop(),
								getSettings,
								now
							)
						);
					}
				} else {
					this.controllers.set(
						leaf,
						new GraphViewController(
							rendererCandidate,
							view.contentEl,
							() => this.scheduleLoop(),
							getSettings,
							now
						)
					);
				}
			}
		}

		for (const [leaf, controller] of this.controllers.entries()) {
			if (!activeLeaves.has(leaf)) {
				controller.dispose();
				this.controllers.delete(leaf);
			}
		}

		if (this.controllers.size === 0) {
			this.stopLoop();
		} else if (this.isAnimationAllowed()) {
			this.scheduleLoop();
		}
	}

	private scheduleLoop(delayMs = 0): void {
		if (!this.isAnimationAllowed() || this.controllers.size === 0) {
			this.stopLoop();
			return;
		}

		if (delayMs > 0) {
			if (this.rafId !== null) return;
			if (this.wakeTimerId !== null) return;
			this.wakeTimerId = window.setTimeout(() => {
				this.wakeTimerId = null;
				this.startRaf();
			}, delayMs);
			return;
		}

		this.clearWakeTimer();
		this.startRaf();
	}

	private startRaf(): void {
		if (this.rafId !== null) return;
		if (!this.isAnimationAllowed() || this.controllers.size === 0) return;

		this.rafId = window.requestAnimationFrame((ts) => {
			this.rafId = null;
			this.tick(ts);
		});
	}

	private tick(now: number): void {
		if (!this.isAnimationAllowed() || this.controllers.size === 0) {
			this.stopLoop();
			return;
		}

		const rawDtMs = this.lastTickMs === null ? 16.67 : Math.max(0, now - this.lastTickMs);
		this.lastTickMs = now;
		const dtSec = Math.min(MAX_FRAME_DT_SEC, rawDtMs * 0.001);
		const dtMs = dtSec * 1000;

		// Integrate phase continuously so changing speed never causes positional jumps.
		this.phaseTime += dtSec * SPEED_FREQUENCY[this.settings.speed];

		let minNextWakeMs = Infinity;
		for (const controller of this.controllers.values()) {
			const next = controller.step(now, dtMs, this.phaseTime, this.settings);
			if (next < minNextWakeMs) {
				minNextWakeMs = next;
			}
		}

		if (minNextWakeMs === 0) {
			this.startRaf();
		} else if (Number.isFinite(minNextWakeMs)) {
			this.lastTickMs = null;
			this.scheduleLoop(minNextWakeMs);
		}
	}

	private clearWakeTimer(): void {
		if (this.wakeTimerId !== null) {
			window.clearTimeout(this.wakeTimerId);
			this.wakeTimerId = null;
		}
	}

	private stopLoop(): void {
		this.clearWakeTimer();
		this.lastTickMs = null;
		if (this.rafId !== null) {
			window.cancelAnimationFrame(this.rafId);
			this.rafId = null;
		}
	}
}

class GraphIdleAnimationSettingTab extends PluginSettingTab {
	constructor(app: App, private readonly plugin: NativeGraphIdleAnimationPlugin) {
		super(app, plugin);
	}

	getControlValue(key: string): unknown {
		switch (key) {
			case "enabled":
				return this.plugin.settings.enabled;
			case "intensity":
				return this.plugin.settings.intensity;
			case "speed":
				return this.plugin.settings.speed;
			case "idleDelayMs":
				return this.plugin.settings.idleDelayMs;
			case "pauseDuringInteraction":
				return this.plugin.settings.pauseDuringInteraction;
			case "pauseHoveredNode":
				return this.plugin.settings.pauseHoveredNode;
			case "resumeTransition":
				return this.plugin.settings.resumeTransition;
			case "respectReducedMotion":
				return this.plugin.settings.respectReducedMotion;
			default:
				return undefined;
		}
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		switch (key) {
			case "enabled":
				if (typeof value === "boolean") this.plugin.settings.enabled = value;
				break;
			case "intensity":
				if (typeof value === "string" && value in INTENSITY_AMPLITUDE) {
					this.plugin.settings.intensity = value as IntensityPreset;
				}
				break;
			case "speed":
				if (typeof value === "string" && value in SPEED_FREQUENCY) {
					this.plugin.settings.speed = value as SpeedPreset;
				}
				break;
			case "idleDelayMs":
				if (typeof value === "number" && Number.isFinite(value)) {
					this.plugin.settings.idleDelayMs = Math.min(
						MAX_IDLE_DELAY_MS,
						Math.max(MIN_IDLE_DELAY_MS, value)
					);
				}
				break;
			case "pauseDuringInteraction":
				if (typeof value === "boolean") this.plugin.settings.pauseDuringInteraction = value;
				break;
			case "pauseHoveredNode":
				if (typeof value === "boolean") this.plugin.settings.pauseHoveredNode = value;
				break;
			case "resumeTransition":
				if (value === "smooth" || value === "instant") {
					this.plugin.settings.resumeTransition = value;
				}
				break;
			case "respectReducedMotion":
				if (typeof value === "boolean") this.plugin.settings.respectReducedMotion = value;
				break;
			default:
				return;
		}

		await this.plugin.saveSettings();
		this.plugin.onRuntimeStateChanged();
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				type: "group",
				heading: "Animation",
				items: [
					{
						name: "Enable animation",
						desc: "Add subtle idle breathing motion to native 2D Graph Views.",
						control: {
							type: "toggle",
							key: "enabled",
							defaultValue: DEFAULT_SETTINGS.enabled,
						},
					},
					{
						name: "Animation intensity",
						desc: "Maximum node displacement around each node's original position.",
						control: {
							type: "dropdown",
							key: "intensity",
							defaultValue: DEFAULT_SETTINGS.intensity,
							options: {
								"ultra-low": "Ultra Low",
								"very-low": "Very Low",
								low: "Low",
								medium: "Medium (Default)",
								high: "High",
								"very-high": "Very High",
								"ultra-high": "Ultra High",
							},
						},
					},
					{
						name: "Animation speed",
						desc: "How quickly nodes move through their organic motion cycles.",
						control: {
							type: "dropdown",
							key: "speed",
							defaultValue: DEFAULT_SETTINGS.speed,
							options: {
								"ultra-slow": "Ultra Slow",
								"very-slow": "Very Slow",
								slow: "Slow",
								moderate: "Moderate (Default)",
								fast: "Fast",
								"very-fast": "Very Fast",
								"ultra-fast": "Ultra Fast",
							},
						},
					},
				],
			},
			{
				type: "group",
				heading: "Interaction",
				items: [
					{
						name: "Idle delay",
						desc: "Time in milliseconds to wait after interaction before resuming (when global pause is enabled).",
						control: {
							type: "slider",
							key: "idleDelayMs",
							defaultValue: DEFAULT_SETTINGS.idleDelayMs,
							min: MIN_IDLE_DELAY_MS,
							max: MAX_IDLE_DELAY_MS,
							step: 250,
							displayFormat: (value) => `${value} ms`,
						},
					},
					{
						name: "Pause during interaction",
						desc: "Globally pause the entire graph animation while moving the pointer, zooming, or panning.",
						control: {
							type: "toggle",
							key: "pauseDuringInteraction",
							defaultValue: DEFAULT_SETTINGS.pauseDuringInteraction,
						},
					},
					{
						name: "Pause hovered node",
						desc: "Lock the hovered node at its current rendered position while other nodes keep moving.",
						control: {
							type: "toggle",
							key: "pauseHoveredNode",
							defaultValue: DEFAULT_SETTINGS.pauseHoveredNode,
						},
					},
					{
						name: "Resume transition",
						desc: "Fade motion in smoothly or start immediately after a global pause.",
						control: {
							type: "dropdown",
							key: "resumeTransition",
							defaultValue: DEFAULT_SETTINGS.resumeTransition,
							options: {
								smooth: "Smooth (Default)",
								instant: "Instant",
							},
						},
					},
				],
			},
			{
				type: "group",
				heading: "Accessibility",
				items: [
					{
						name: "Respect reduced motion preference",
						desc: "Automatically disable animation when the OS requests reduced motion.",
						control: {
							type: "toggle",
							key: "respectReducedMotion",
							defaultValue: DEFAULT_SETTINGS.respectReducedMotion,
						},
					},
				],
			},
			{
				type: "group",
				heading: "Maintenance",
				items: [
					{
						name: "Restore default settings",
						desc: "Reset all settings to their default values.",
						action: () => {
							void (async () => {
								this.plugin.settings = { ...DEFAULT_SETTINGS };
								await this.plugin.saveSettings();
								this.plugin.onRuntimeStateChanged();
								this.update();
							})();
						},
					},
				],
			},
		];
	}
}
