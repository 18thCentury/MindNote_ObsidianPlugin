import { ItemView, WorkspaceLeaf, TFile, TFolder, normalizePath, Notice } from "obsidian";
import MindElixir, { Options } from "mind-elixir";
import { ZipManager } from "./zipManager";
import { CompressedMindmapSettings } from "./main";

export const VIEW_TYPE_MINDMAP = "compressed-mindmap-view";

function sanitizeFileName(name: string): string {
    // Remove illegal characters: \ / : * ? " < > |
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

        // Register DOM click listener once
        this.contentEl.addEventListener('click', (e) => {
            const target = e.target as HTMLElement;
            console.log("[Mindmap] DOM Click on:", target.tagName, target.className);

            // Check if we clicked a topic content area
            const tpcEl = target.closest('me-tpc');
            if (tpcEl) {
                console.log("[Mindmap] Topic element detected");
                // Try to find the node ID from the parent chain
                const nodeId = tpcEl.closest('me-node')?.getAttribute('data-nodeid') ||
                    tpcEl.parentElement?.getAttribute('data-nodeid');

                console.log("[Mindmap] Resolved nodeId:", nodeId);

                if (nodeId && this.mindmap) {
                    const node = this.mindmap.getNodeById(nodeId);
                    if (node) {
                        console.log("[Mindmap] Found node object by ID:", node.id);
                        this.openNodeFile(node);
                        return;
                    }
                }

                // Fallback: Use topic text if ID lookup fails
                const topic = (tpcEl as HTMLElement).innerText.trim();
                console.log("[Mindmap] ID lookup failed, falling back to topic:", topic);
                if (topic) {
                    this.openNodeFile(topic);
                }
            } else {
                // Check if we clicked on the background to unselect
                const isBackground = target.tagName === 'ME-NODES' || target.tagName === 'SVG' || target.classList.contains('mindmap-container');
                if (isBackground) {
                    console.log("[Mindmap] Background clicked, closing file");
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

        // Bootstrap fileName attributes for all nodes if missing
        const bootstrap = async (node: any) => {
            if (!node.fileName && node.topic) {
                node.fileName = await this.generateUniqueFileName(node.topic);
            }
            if (node.children) {
                for (const child of node.children) {
                    await bootstrap(child);
                }
            }
        };
        await bootstrap(data.nodeData);

        // Ensure root node file exists
        if (data.nodeData) {
            await this.ensureFileExists(data.nodeData);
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
            theme: customTheme,
        };

        try {
            this.mindmap = new (MindElixir as any)(options);
            this.mindmap.init(data);

            this.mindmap.bus.addListener("operation", (operation: any) => {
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
                    this.openNodeFile(node);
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

        // Clean up internal custom attributes before saving to avoid cluttering if needed,
        // but we actually WANT to keep fileName in the JSON for sync.

        const mapJsonPath = normalizePath(`${this.tempFolderPath}/map.json`);

        if (!await this.app.vault.adapter.exists(this.tempFolderPath)) {
            await this.app.vault.createFolder(this.tempFolderPath);
        }

        await this.app.vault.adapter.write(mapJsonPath, JSON.stringify(data, null, 2));
        await this.zipManager.compressFromFolder(this.mnFile, this.tempFolderPath);
    }

    private async generateUniqueFileName(topic: string, excludeId?: string): Promise<string> {
        const baseName = sanitizeFileName(topic) || "Untitled";
        let fileName = `${baseName}.md`;
        let counter = 1;

        const mdFolder = normalizePath(`${this.tempFolderPath}/md`);

        while (await this.app.vault.adapter.exists(normalizePath(`${mdFolder}/${fileName}`))) {
            // Check if this file actually belongs to a DIFFERENT node
            // This is a bit complex since we don't have a reverse map easily, 
            // but we can just append a counter to be safe.
            fileName = `${baseName} (${counter}).md`;
            counter++;
        }
        return fileName;
    }


    async handleOperation(operation: any) {
        if (!operation || !operation.obj) return;
        const { name, obj } = operation;
        const node = obj;
        const origin = (operation as any).origin;

        const mdFolder = normalizePath(`${this.tempFolderPath}/md`);

        if (name === "finishEdit") {
            if (!node || !node.topic) return;

            // If topic changed, we might want to rename the file for tab clarity
            if (origin && origin !== node.topic) {
                const oldFileName = node.fileName;
                const newFileName = await this.generateUniqueFileName(node.topic);

                if (oldFileName && oldFileName !== newFileName) {
                    const oldPath = normalizePath(`${mdFolder}/${oldFileName}`);
                    const newPath = normalizePath(`${mdFolder}/${newFileName}`);
                    const oldFile = this.app.vault.getAbstractFileByPath(oldPath);

                    if (oldFile instanceof TFile) {
                        try {
                            await this.app.vault.rename(oldFile, newPath);
                            node.fileName = newFileName;
                        } catch (e) {
                            console.warn("Failed to rename file, keeping old name:", e);
                        }
                    } else {
                        node.fileName = newFileName;
                        await this.ensureFileExists(node);
                    }
                }
            } else {
                await this.ensureFileExists(node);
            }
            await this.openNodeFile(node);
        } else if (name === "removeNode") {
            if (!node || !node.fileName) return;
            const filePath = normalizePath(`${mdFolder}/${node.fileName}`);
            const file = this.app.vault.getAbstractFileByPath(filePath);
            if (file instanceof TFile) {
                await this.app.vault.trash(file, true);
            }
        } else if (name === "addChild" || name === "insertSibling" || name === "insertParent") {
            if (node && node.topic) {
                if (!node.fileName) {
                    node.fileName = await this.generateUniqueFileName(node.topic);
                }
                await this.ensureFileExists(node);
            }
        }
    }

    async ensureFileExists(node: any) {
        if (!node || !node.topic) return;

        if (!node.fileName) {
            node.fileName = await this.generateUniqueFileName(node.topic);
        }

        const mdFolder = normalizePath(`${this.tempFolderPath}/md`);
        const filePath = normalizePath(`${mdFolder}/${node.fileName}`);

        const folders = mdFolder.split('/');
        let currentPath = "";
        for (const folder of folders) {
            currentPath = currentPath ? `${currentPath}/${folder}` : folder;
            if (!await this.app.vault.adapter.exists(currentPath)) {
                await this.app.vault.createFolder(currentPath);
            }
        }

        if (!await this.app.vault.adapter.exists(filePath)) {
            try {
                await this.app.vault.create(filePath, `# ${node.topic}\n\n`);
            } catch (e) {
                console.warn("Failed to create file:", filePath);
            }
        }
    }

    async openNodeFile(node: any) {
        console.log("[Mindmap] openNodeFile triggered for:", node);
        if (!node) return;

        let nodeObj = node;
        let topic = "";
        let fileName = "";

        if (typeof node === 'string') {
            topic = node;
            fileName = `${sanitizeFileName(node)}.md`;
            nodeObj = { topic, fileName };
            console.log("[Mindmap] Processing as string input:", fileName);
        } else {
            topic = node.topic;
            fileName = node.fileName || `${sanitizeFileName(topic)}.md`;
            nodeObj = node;
            // Ensure nodeObj has fileName for ensureFileExists
            if (!nodeObj.fileName) nodeObj.fileName = fileName;
            console.log("[Mindmap] Processing as node object:", fileName);
        }

        if (!topic) return;

        await this.ensureFileExists(nodeObj);

        // Double check filename after ensureFileExists (which might bootstrap it)
        fileName = nodeObj.fileName || fileName;
        const filePath = normalizePath(`${this.tempFolderPath}/md/${fileName}`);
        console.log("[Mindmap] Final file path:", filePath);

        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (file instanceof TFile) {
            console.log("[Mindmap] File confirmed! Showing in workspace.");
            let targetLeaf: WorkspaceLeaf | null = null;
            this.app.workspace.iterateAllLeaves(leaf => {
                if ((leaf as any).isMindmapEditor) {
                    targetLeaf = leaf;
                }
            });

            if (!targetLeaf) {
                targetLeaf = this.app.workspace.getLeaf('split', 'vertical');
                (targetLeaf as any).isMindmapEditor = true;
            }

            this.mdLeaf = targetLeaf;
            if (this.mdLeaf) {
                await this.mdLeaf.openFile(file);
                this.app.workspace.revealLeaf(this.mdLeaf);
            }
        } else {
            console.error("[Mindmap] FAILED: File does not exist at path:", filePath);
            // Fallback: try topic name directly if attribute-based lookup fails
            const fallbackPath = normalizePath(`${this.tempFolderPath}/md/${sanitizeFileName(topic)}.md`);
            if (fallbackPath !== filePath) {
                console.log("[Mindmap] Trying fallback path:", fallbackPath);
                const fallbackFile = this.app.vault.getAbstractFileByPath(fallbackPath);
                if (fallbackFile instanceof TFile) {
                    // ... open fallback if needed
                }
            }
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
        // Cleanup if needed
    }
}
