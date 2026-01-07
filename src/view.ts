import { ItemView, WorkspaceLeaf, TFile, TFolder, normalizePath, Notice } from "obsidian";
import MindElixir, { Options } from "mind-elixir";
import { ZipManager } from "./zipManager";
import { CompressedMindmapSettings } from "./main";

export const VIEW_TYPE_MINDMAP = "compressed-mindmap-view";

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
        this.settings = settings;
        if (this.mindmap) {
            const data = this.mindmap.getData();
            this.initMindmap(data).catch(e => {
                console.error("Failed to re-init mindmap:", e);
            });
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

            // Check if we clicked a node
            const nodeEl = target.closest('me-tpc');
            if (nodeEl) {
                const topic = (nodeEl as HTMLElement).innerText.trim();
                console.log("DOM Selection Fallback - Topic:", topic);
                if (topic) {
                    this.openNodeFile(topic);
                }
            } else {
                // Check if we clicked on the background to unselect
                const isBackground = target.tagName === 'ME-NODES' || target.tagName === 'SVG' || target.classList.contains('mindmap-container');
                if (isBackground) {
                    console.log("DOM Unselection Fallback");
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

        // Ensure root node file exists
        if (data.nodeData && data.nodeData.topic) {
            await this.ensureFileExists(data.nodeData.topic);
        }

        await this.initMindmap(data);
    }

    async initMindmap(data: any) {
        const mindmapEl = this.contentEl.querySelector("#map") as HTMLElement;
        if (!mindmapEl) return;

        // Clean up previous instance if it exists
        if (this.mindmap) {
            mindmapEl.empty();
        }

        console.log("[Mindmap] Initializing MindElixir with settings:", this.settings);

        // Get built-in theme as base
        const baseTheme = this.settings.theme === "dark"
            ? (MindElixir as any).DARK_THEME
            : (MindElixir as any).THEME;

        // Create custom theme with user settings applied to cssVar
        // IMPORTANT: 'type' property is required for changeTheme to work correctly
        const customTheme = {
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
            },
        };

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
                if (node && node.topic) {
                    this.openNodeFile(node.topic);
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

        const data = this.mindmap.getData();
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
        const origin = (operation as any).origin;

        const mdFolder = normalizePath(`${this.tempFolderPath}/md`);

        if (name === "finishEdit") {
            if (!node || !node.topic) return;
            if (origin && origin !== node.topic) {
                const oldPath = normalizePath(`${mdFolder}/${origin}.md`);
                const newPath = normalizePath(`${mdFolder}/${node.topic}.md`);
                const oldFile = this.app.vault.getAbstractFileByPath(oldPath);
                if (oldFile instanceof TFile) {
                    await this.app.vault.rename(oldFile, newPath);
                } else {
                    await this.ensureFileExists(node.topic);
                }
            } else {
                await this.ensureFileExists(node.topic);
            }
            await this.openNodeFile(node.topic);
        } else if (name === "removeNode") {
            if (!node || !node.topic) return;
            const filePath = normalizePath(`${mdFolder}/${node.topic}.md`);
            const file = this.app.vault.getAbstractFileByPath(filePath);
            if (file instanceof TFile) {
                await this.app.vault.trash(file, true);
            }
        } else if (name === "addChild" || name === "insertSibling" || name === "insertParent") {
            if (node && node.topic) {
                await this.ensureFileExists(node.topic);
            }
        }
    }

    async ensureFileExists(nodeTitle: string) {
        if (!nodeTitle) return;
        const mdFolder = normalizePath(`${this.tempFolderPath}/md`);
        const filePath = normalizePath(`${mdFolder}/${nodeTitle}.md`);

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
                await this.app.vault.create(filePath, `# ${nodeTitle}\n\n`);
            } catch (e) {
                console.warn("Failed to create file:", filePath);
            }
        }
    }

    async openNodeFile(nodeTitle: string) {
        if (!nodeTitle) return;
        const mdFolder = normalizePath(`${this.tempFolderPath}/md`);
        const filePath = normalizePath(`${mdFolder}/${nodeTitle}.md`);

        await this.ensureFileExists(nodeTitle);

        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (file instanceof TFile) {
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
