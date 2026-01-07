import { ItemView, WorkspaceLeaf, TFile, TFolder, normalizePath, Notice } from "obsidian";
import MindElixir, { Options } from "mind-elixir";
import { ZipManager } from "./zipManager";
import { CompressedMindmapSettings } from "./main";

export const VIEW_TYPE_MINDMAP = "compressed-mindmap-view";

function sanitizeFileName(name: string): string {
    return name.replace(/[\\/:*?"<>|]/g, '-').trim();
}

export class MindmapView extends ItemView {
    mindmap: any;
    mnFile: TFile | null = null;
    tempFolderPath: string = "";
    zipManager: ZipManager;
    contentEl: HTMLElement;
    mdLeaf: WorkspaceLeaf | null = null;
    settings: CompressedMindmapSettings;

    constructor(leaf: WorkspaceLeaf, settings: CompressedMindmapSettings) {
        super(leaf);
        this.zipManager = new ZipManager(this.app.vault);
        this.contentEl = this.containerEl.children[1] as HTMLElement;
        this.settings = settings;
    }

    updateSettings(settings: CompressedMindmapSettings) {
        const oldDirection = this.settings.direction;
        const oldTheme = this.settings.theme;
        this.settings = settings;

        if (this.mindmap) {
            // 1. Update Theme (and Layout via CSS variables)
            const customTheme = this.getCustomTheme();
            this.mindmap.changeTheme(customTheme);
            this.updateLineWidthStyles();

            // 2. Update Direction if changed
            if (oldDirection !== this.settings.direction) {
                if (this.settings.direction === 0) this.mindmap.initLeft();
                else if (this.settings.direction === 1) this.mindmap.initRight();
                else this.mindmap.initSide();
            }

            console.log("[Mindmap] Settings updated incrementally.");
        }
    }

    getViewType() {
        return VIEW_TYPE_MINDMAP;
    }

    getDisplayText() {
        return this.mnFile ? this.mnFile.basename : "Mindmap";
    }

    async onOpen() {
        this.contentEl.empty();
        const mindmapEl = this.contentEl.createDiv({ cls: "mindmap-container", attr: { id: "map" } });
        mindmapEl.style.width = "100%";
        mindmapEl.style.height = "100%";

        // Register DOM click listener for ID-based retrieval
        this.contentEl.addEventListener('click', (e) => {
            const target = e.target as HTMLElement;
            const tpcEl = target.closest('me-tpc');

            console.log("[Mindmap] DOM Click on:", target.tagName, target.className);

            if (tpcEl) {
                console.log("[Mindmap] Topic element detected:", tpcEl.tagName);
                // Aggressive ID lookup: check the tpc element itself first!
                const nodeId = tpcEl.getAttribute('data-nodeid') ||
                    tpcEl.closest('me-node')?.getAttribute('data-nodeid') ||
                    tpcEl.parentElement?.getAttribute('data-nodeid');

                console.log("[Mindmap] Resolved ID for click:", nodeId);

                if (nodeId) {
                    this.openNodeFile(nodeId, tpcEl.textContent || "");
                    return;
                } else {
                    console.warn("[Mindmap] Could not find data-nodeid on topic or parents");
                }
            } else {
                const isBackground = target.tagName === 'ME-NODES' || target.tagName === 'SVG' || target.classList.contains('mindmap-container');
                if (isBackground) {
                    this.closeNodeFile();
                }
            }
        }, true);
    }

    async setFile(file: TFile) {
        this.mnFile = file;
        this.tempFolderPath = normalizePath(`${file.parent?.path}/${file.basename}.mn_data`);

        await this.zipManager.extractToFolder(file, this.tempFolderPath);

        const mapJsonPath = normalizePath(`${this.tempFolderPath}/map.json`);
        let data;
        if (await this.app.vault.adapter.exists(mapJsonPath)) {
            const mapJsonContent = await this.app.vault.adapter.read(mapJsonPath);
            data = JSON.parse(mapJsonContent);
        } else {
            data = MindElixir.new("New Mindmap");
        }

        // Bootstrap IDs: Just ensure they exist and handle migration
        const bootstrap = async (node: any) => {
            if (node.id) {
                await this.ensureFileExists(node.id, node.topic);
            }
            if (node.children) {
                for (const child of node.children) {
                    await bootstrap(child);
                }
            }
        };
        if (data.nodeData) {
            await bootstrap(data.nodeData);
        }

        // Ensure root node file exists
        if (data.nodeData) {
            await this.ensureFileExists(data.nodeData.id, data.nodeData.topic);
        }

        await this.initMindmap(data);
    }

    getCustomTheme() {
        // Get built-in theme as base
        const baseTheme = this.settings.theme === "dark"
            ? (MindElixir as any).DARK_THEME
            : (MindElixir as any).THEME;

        // Create custom theme with user settings applied to cssVar
        // IMPORTANT: 'type' property is required for changeTheme to work correctly
        return {
            ...baseTheme,
            type: this.settings.theme === "dark" ? 'dark' : 'light',
            name: baseTheme?.name || 'Custom',
            palette: baseTheme?.palette || ['#848FA0', '#748BE9', '#D2F9FE', '#4145A5', '#789AFA', '#706CF4', '#EF987F', '#775DD5', '#FCEECF', '#DA7FBC'],
            cssVar: {
                ...baseTheme?.cssVar,
                '--node-gap-x': `${this.settings.horizontalGap}px`,
                '--node-gap-y': `${this.settings.verticalGap}px`,
                '--main-gap-x': `${this.settings.mainHorizontalGap}px`,
                '--main-gap-y': `${this.settings.mainVerticalGap}px`,
                '--topic-padding': `${this.settings.topicPadding}px`,
                '--main-radius': `${this.settings.nodeRadius}px`,
                '--root-radius': `${this.settings.rootRadius}px`,
                '--line-width': `${this.settings.lineWidth}px`,
            },
        };
    }

    updateLineWidthStyles() {
        const styleId = 'mind-elixir-overrides';
        let styleEl = document.getElementById(styleId);
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = styleId;
            document.head.appendChild(styleEl);
        }
        styleEl.textContent = `
            .map-container .lines path,
            .map-container .subLines path {
                stroke-width: var(--line-width) !important;
            }
        `;
    }

    async initMindmap(data: any) {
        const mindmapEl = this.contentEl.querySelector("#map") as HTMLElement;
        if (!mindmapEl) return;

        // Clean up previous instance if it exists
        if (this.mindmap) {
            try {
                this.mindmap.destroy();
            } catch (e) {
                console.warn("Error destroying previous mindmap instance:", e);
            }
            mindmapEl.empty();
        }

        console.log("[Mindmap] Initializing MindElixir with settings:", this.settings);

        const customTheme = this.getCustomTheme();
        this.updateLineWidthStyles();

        console.log("[Mindmap] Custom theme:", customTheme);

        const options: Options = {
            el: mindmapEl,
            direction: this.settings.direction as 0 | 1 | 2,
            draggable: true,
            contextMenu: true,
            toolBar: true,
            keypress: true,
            theme: this.getCustomTheme(),
            allowUndo: true,
        };

        try {
            this.mindmap = new (MindElixir as any)(options);
            this.mindmap.init(data);

            this.mindmap.bus.addListener("operation", (operation: any) => {
                console.log("[Mindmap] Operation bus received:", operation.name, operation);
                this.handleOperation(operation).catch(e => {
                    new Notice("Error handling operation: " + e);
                    console.error("Operation Error:", e);
                });
                this.saveData();
            });

            // Selection events as backup to DOM listener
            const onSelect = (node: any) => {
                console.log("[Mindmap] onSelect data:", node);
                if (node) {
                    this.openNodeFile(node.id, node.topic);
                }
            };
            const onUnselect = () => {
                this.closeNodeFile();
            };

            const events = ["selectNode", "unselectNode", "select-node", "unselect-node"];
            events.forEach(ev => {
                this.mindmap.bus.addListener(ev, (data: any) => {
                    if (ev.includes("unselect")) onUnselect();
                    else onSelect(data);
                });
            });
        } catch (e) {
            console.error("Error during MindElixir init:", e);
            new Notice("Failed to initialize Mindmap view");
        }

        console.log("[Mindmap] MindElixir initialized successfully with options:", options);
    }

    async saveData() {
        if (!this.mnFile || !this.mindmap) return;

        // Get data and strip display settings to keep file clean
        const data = this.mindmap.getData();
        delete data.theme;
        delete data.direction;

        const mapJsonPath = normalizePath(`${this.tempFolderPath}/map.json`);

        if (!await this.app.vault.adapter.exists(this.tempFolderPath)) {
            await this.app.vault.createFolder(this.tempFolderPath);
        }

        await this.app.vault.adapter.write(mapJsonPath, JSON.stringify(data, null, 2));
        await this.zipManager.compressFromFolder(this.mnFile, this.tempFolderPath);
    }


    async handleOperation(operation: any) {
        if (!operation || !operation.obj) return;
        const { name, obj } = operation;
        const node = obj;

        if (name === "finishEdit") {
            await this.openNodeFile(node.id, node.topic);
        } else if (name === "removeNode") {
            await this.moveNodeFilesToTrashRecursive(node);
        } else if (name === "addChild" || name === "insertSibling" || name === "insertParent") {
            if (node && node.id) {
                await this.ensureFileExists(node.id, node.topic);
            }
        }
    }

    async moveNodeFilesToTrashRecursive(node: any) {
        if (!node || !node.id) {
            console.warn("[Mindmap] Skipping trash move for node without ID:", node);
            return;
        }

        const mdFolder = normalizePath(`${this.tempFolderPath}/md`);
        const trashFolder = normalizePath(`${this.tempFolderPath}/.session_trash`);

        console.log("[Mindmap] Trashing file for node:", node.id, node.topic);

        if (!await this.app.vault.adapter.exists(trashFolder)) {
            console.log("[Mindmap] Creating session trash folder");
            await this.app.vault.createFolder(trashFolder);
        }

        const filePath = normalizePath(`${mdFolder}/${node.id}.md`);
        const trashPath = normalizePath(`${trashFolder}/${node.id}.md`);

        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (file instanceof TFile) {
            console.log("[Mindmap] Moving file to trash:", filePath, "->", trashPath);
            if (await this.app.vault.adapter.exists(trashPath)) {
                await this.app.vault.adapter.remove(trashPath);
            }
            await this.app.vault.rename(file, trashPath);
        } else {
            console.log("[Mindmap] No physical file found for node ID:", node.id);
        }

        if (node.children && node.children.length > 0) {
            console.log(`[Mindmap] Recursing into ${node.children.length} children of ${node.id}`);
            for (const child of node.children) {
                await this.moveNodeFilesToTrashRecursive(child);
            }
        }
    }

    async ensureFileExists(nodeId: string, topic: string) {
        if (!nodeId) return;

        const mdFolder = normalizePath(`${this.tempFolderPath}/md`);
        const idPath = normalizePath(`${mdFolder}/${nodeId}.md`);

        // Create directory structure
        const folders = mdFolder.split('/');
        let currentPath = "";
        for (const folder of folders) {
            currentPath = currentPath ? `${currentPath}/${folder}` : folder;
            if (!await this.app.vault.adapter.exists(currentPath)) {
                await this.app.vault.createFolder(currentPath);
            }
        }

        const trashPath = normalizePath(`${this.tempFolderPath}/.session_trash/${nodeId}.md`);

        if (!await this.app.vault.adapter.exists(idPath)) {
            // Priority 1: Restore from session trash (Undo support)
            const trashFile = this.app.vault.getAbstractFileByPath(trashPath);
            if (trashFile instanceof TFile) {
                console.log(`[Mindmap] Restoring ${nodeId}.md from session trash`);
                await this.app.vault.rename(trashFile, idPath);
                return;
            }

            // Priority 2: Migration check
            const topicPath = normalizePath(`${mdFolder}/${sanitizeFileName(topic)}.md`);
            const topicFile = this.app.vault.getAbstractFileByPath(topicPath);

            if (topicFile instanceof TFile) {
                console.log(`[Mindmap] Migrating ${topicFile.name} to ID-based: ${nodeId}.md`);
                await this.app.vault.rename(topicFile, idPath);
            } else {
                try {
                    await this.app.vault.create(idPath, `# ${topic}\n\n`);
                } catch (e) {
                    console.warn("Failed to create file:", idPath);
                }
            }
        }
    }

    async openNodeFile(nodeId: string, topic: string) {
        console.log("[Mindmap] openNodeFile called for:", nodeId, topic);
        if (!nodeId) return;

        await this.ensureFileExists(nodeId, topic);

        const filePath = normalizePath(`${this.tempFolderPath}/md/${nodeId}.md`);
        console.log("[Mindmap] Searching for file at:", filePath);

        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (file instanceof TFile) {
            console.log("[Mindmap] File found, opening...");
            let targetLeaf: WorkspaceLeaf | null = null;
            this.app.workspace.iterateAllLeaves(leaf => {
                if ((leaf as any).isMindmapEditor) {
                    targetLeaf = leaf;
                }
            });

            if (!targetLeaf) {
                console.log("[Mindmap] Creating new editor leaf");
                targetLeaf = this.app.workspace.getLeaf('split', 'vertical');
                (targetLeaf as any).isMindmapEditor = true;
            }

            this.mdLeaf = targetLeaf;
            if (this.mdLeaf) {
                await this.mdLeaf.openFile(file);
                this.app.workspace.revealLeaf(this.mdLeaf);
            }
        } else {
            console.error("[Mindmap] File NOT found at path:", filePath);
        }
    }

    async closeNodeFile() {
        this.app.workspace.iterateAllLeaves(leaf => {
            if ((leaf as any).isMindmapEditor) {
                leaf.detach();
            }
        });
        this.mdLeaf = null;
    }

    async onClose() {
        if (this.tempFolderPath) {
            const trashPath = normalizePath(`${this.tempFolderPath}/.session_trash`);
            if (await this.app.vault.adapter.exists(trashPath)) {
                await this.app.vault.adapter.rmdir(trashPath, true);
            }
        }
        if (this.mindmap) {
            this.mindmap.destroy();
        }
    }
}
