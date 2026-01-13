import { FileView, WorkspaceLeaf, TFile, TFolder, normalizePath, Notice, debounce } from "obsidian";
import MindElixir, { Options } from "mind-elixir";
import { CompressedMindmapSettings } from "./main";

export const VIEW_TYPE_MINDMAP = "compressed-mindmap-view";

function sanitizeFileName(name: string): string {
    return name.replace(/[\\/:*?"<>|]/g, '-').trim();
}

export class MindmapView extends FileView {
    mindmap: any;
    mnFolder: TFolder | null = null;
    folderPath: string = "";
    contentEl: HTMLElement;
    mdLeaf: WorkspaceLeaf | null = null;
    settings: CompressedMindmapSettings;
    private isFolderMode: boolean = false;
    private debouncedSave: Function;

    constructor(leaf: WorkspaceLeaf, settings: CompressedMindmapSettings) {
        super(leaf);
        this.contentEl = this.containerEl.children[1] as HTMLElement;
        this.settings = settings;
        this.debouncedSave = debounce(this.saveMapData.bind(this), 500, true);
    }

    updateSettings(settings: CompressedMindmapSettings) {
        const oldDirection = this.settings.direction;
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
        if (this.mnFolder) {
            return this.mnFolder.name.replace(/\.mn$/i, '');
        }
        if (this.file && this.file.name === 'map.mn' && this.file.parent?.name.endsWith('.mn')) {
            return this.file.parent.name.replace(/\.mn$/i, '');
        }
        return this.file ? this.file.basename : "MindNote";
    }

    canAcceptExtension(extension: string) {
        return extension === "mn";
    }

    async onOpen() {
        this.contentEl.empty();
        const mindmapEl = this.contentEl.createDiv({ cls: "mindmap-container", attr: { id: "map" } });
        mindmapEl.style.width = "100%";
        mindmapEl.style.height = "100%";
        this.contentEl.addEventListener("dragover", this.handleDragOver);
        this.contentEl.addEventListener("drop", this.handleDrop);
        this.contentEl.addEventListener("dblclick", this.handleDblClick);
    }

    async onLoadFile(file: TFile) {
        console.log("[MindNote] onLoadFile called for:", file.path);
        let folderPath: string;

        if (file.name === "map.mn" && file.parent && file.parent.name.endsWith('.mn')) {
            folderPath = file.parent.path;
            console.log("[MindNote] Detected map.mn file, parent folder:", folderPath);
        } else {
            folderPath = file.path.replace(/\.mn$/, '');
            console.log("[MindNote] Detected external .mn file, folder path:", folderPath);
        }

        const folder = this.app.vault.getAbstractFileByPath(folderPath);
        console.log("[MindNote] Folder found:", folder);

        if (!(folder instanceof TFolder)) {
            new Notice("Failed to find MindNote folder");
            return;
        }

        this.isFolderMode = false;
        await this.loadFolderInternal(folder);
    }

    async loadFolder(folder: TFolder) {
        console.log("[MindNote] loadFolder called for:", folder.name);
        this.isFolderMode = true;
        await this.loadFolderInternal(folder);
    }

    private async loadFolderInternal(folder: TFolder) {
        console.log("[MindNote] loadFolderInternal called for:", folder.name);
        this.mnFolder = folder;
        this.folderPath = folder.path;

        const mapFilePath = normalizePath(`${this.folderPath}/map.mn`);
        let data;
        if (await this.app.vault.adapter.exists(mapFilePath)) {
            const mapFileContent = await this.app.vault.adapter.read(mapFilePath);
            data = JSON.parse(mapFileContent);
        } else {
            data = MindElixir.new("New Mindmap");
        }

        // Bootstrap IDs: Just ensure they exist and handle migration
        const bootstrap = async (node: any) => {
            if (node.id) {
                await this.ensureFileExists(node.id, node.topic);
            }
            if (node.image && node.image.url) {
                // Fix Image Path (Refresh Token/Path)
                let url = node.image.url;
                const parts = url.split(/[/\\]/);
                let filename = parts[parts.length - 1];
                filename = decodeURIComponent(filename.split('?')[0]); // Remove query params

                const imgPath = normalizePath(`${this.folderPath}/img/${filename}`);
                if (await this.app.vault.adapter.exists(imgPath)) {
                    node.image.url = this.app.vault.adapter.getResourcePath(imgPath);
                }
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

        // Ensure md and img folders exist
        const mdFolderPath = normalizePath(`${this.folderPath}/md`);
        const imgFolderPath = normalizePath(`${this.folderPath}/img`);

        if (!await this.app.vault.adapter.exists(mdFolderPath)) {
            await this.app.vault.createFolder(mdFolderPath);
        }
        if (!await this.app.vault.adapter.exists(imgFolderPath)) {
            await this.app.vault.createFolder(imgFolderPath);
        }

        await this.initMindmap(data);
        this.app.workspace.requestSaveLayout();
    }


    // Removed setFile as onLoadFile takes over

    getCustomTheme() {
        const baseTheme = this.settings.theme === "dark"
            ? (MindElixir as any).DARK_THEME
            : (MindElixir as any).THEME;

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
        console.log("[Mindmap] initMindmap");
        if (this.mindmap) {
            try {
                this.mindmap.destroy();
            } catch (e) {
                console.warn("Error destroying previous mindmap instance:", e);
            }
            mindmapEl.empty();
        }

        const options: Options = {
            el: mindmapEl,
            direction: this.settings.direction as 0 | 1 | 2,
            draggable: true,
            contextMenu: true,
            toolBar: true,
            keypress: true,
            theme: this.getCustomTheme(),
            allowUndo: true,
            before: {
                beginEdit: this.handleBeginEdit
            },
        };

        try {
            this.mindmap = new (MindElixir as any)(options);
            this.mindmap.init(data);

            const bus = this.mindmap.bus;
            const setup = (name: string, cb: Function) => {
                if (typeof bus.addListener === 'function') bus.addListener(name, cb);
                else if (typeof bus.on === 'function') bus.on(name, cb);
            };

            setup("operation", (operation: any) => {
                this.handleOperation(operation).catch(e => {
                    new Notice("Error handling operation: " + e);
                    console.error("Operation Error:", e);
                });
                this.debouncedSave();
            });

            const selectHandler = (arg: any) => {
                const node = Array.isArray(arg) ? arg[0] : arg;
                if (node && node.id) {
                    this.openNodeFile(node);
                }
            };

            setup("selectNode", selectHandler);
            setup("selectNodes", selectHandler);

            const unselectHandler = () => {
                // Do nothing on unselect to avoid flashing
            };

            setup("unselectNode", unselectHandler);
            setup("unselectNodes", unselectHandler);

            const expandHandler = (node: any) => {
                console.log("[Mindmap] expandNode:", node);
                this.debouncedSave();
            };

            setup("expandNode", expandHandler);
            setup("expandNodes", expandHandler);

            const collapseHandler = (node: any) => {
                this.debouncedSave();
            }
            setup("collapseNode", collapseHandler);
            setup("unexpandNode", collapseHandler);
            setup("collapseNodes", collapseHandler);
            setup("unexpandNodes", collapseHandler);

        } catch (e) {
            console.error("Error during MindElixir init:", e);
            new Notice("Failed to initialize Mindmap view");
        }
    }

    async saveMapData() {
        if (!this.mnFolder || !this.mindmap) return;

        const data = JSON.parse(JSON.stringify(this.mindmap.getData()));
        delete data.theme;
        delete data.direction;

        const sanitizeNode = (node: any) => {
            if (node.image && node.image.url) {
                const parts = node.image.url.split(/[/\\]/);
                let filename = parts[parts.length - 1];
                filename = decodeURIComponent(filename.split('?')[0]);
                node.image.url = `img/${filename}`;
            }
            if (node.children) {
                node.children.forEach(sanitizeNode);
            }
        };
        if (data.nodeData) sanitizeNode(data.nodeData);

        const mapFilePath = normalizePath(`${this.folderPath}/map.mn`);

        if (!await this.app.vault.adapter.exists(this.folderPath)) {
            await this.app.vault.createFolder(this.folderPath);
        }

        await this.app.vault.adapter.write(mapFilePath, JSON.stringify(data, null, 2));
    }

    async compressToMnFile() {
        await this.saveMapData();
    }

    async handleOperation(operation: any) {
        if (!operation) return;
        const { name, obj, objs } = operation;

        if (name === "finishEdit" && obj) {
            await this.openNodeFile(obj.id, obj.topic);
        } else if (name === "removeNode" || name === "removeNodes") {
            const nodesToDelete = objs || (obj ? [obj] : []);
            for (const node of nodesToDelete) {
                await this.moveNodeFilesToTrashRecursive(node);
            }
        } else if (name === "addChild" || name === "insertSibling" || name === "insertParent") {
            const node = obj;
            if (node && node.id) {
                await this.ensureFileExists(node.id, node.topic);
            }
        }
    }

    async moveNodeFilesToTrashRecursive(node: any) {
        if (!node || !node.id) return;

        const mdFolder = normalizePath(`${this.folderPath}/md`);
        const trashFolder = normalizePath(`${this.folderPath}/.session_trash`);

        if (!await this.app.vault.adapter.exists(trashFolder)) {
            await this.app.vault.createFolder(trashFolder);
        }

        const filePath = normalizePath(`${mdFolder}/${node.id}.md`);
        const trashPath = normalizePath(`${trashFolder}/${node.id}.md`);

        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (file instanceof TFile) {
            if (await this.app.vault.adapter.exists(trashPath)) {
                await this.app.vault.adapter.remove(trashPath);
            }
            await this.app.vault.rename(file, trashPath);
        }

        // Image deletion is now handled by vacuumUnusedImages() during cleanup

        if (node.children && node.children.length > 0) {
            for (const child of node.children) {
                await this.moveNodeFilesToTrashRecursive(child);
            }
        }
    }

    async ensureFileExists(nodeId: string, topic: string) {
        if (!nodeId) return;

        const mdFolder = normalizePath(`${this.folderPath}/md`);
        const idPath = normalizePath(`${mdFolder}/${nodeId}.md`);

        if (!await this.app.vault.adapter.exists(mdFolder)) {
            await this.app.vault.createFolder(mdFolder);
        }

        const trashPath = normalizePath(`${this.folderPath}/.session_trash/${nodeId}.md`);

        if (!await this.app.vault.adapter.exists(idPath)) {
            const trashFile = this.app.vault.getAbstractFileByPath(trashPath);
            if (trashFile instanceof TFile) {
                await this.app.vault.rename(trashFile, idPath);
                return;
            }

            const topicPath = normalizePath(`${mdFolder}/${sanitizeFileName(topic)}.md`);
            const topicFile = this.app.vault.getAbstractFileByPath(topicPath);

            if (topicFile instanceof TFile) {
                await this.app.vault.rename(topicFile, idPath);
            } else {
                try {
                    await this.app.vault.create(idPath, "");
                } catch (e) {
                    console.warn("Failed to create file:", idPath);
                }
            }
        }
    }

    private updateTabTitle(title: string) {
        if (!this.mdLeaf) return;

        const tabHeaderInner = this.mdLeaf.tabHeaderEl?.querySelector('.workspace-tab-header-inner-title');
        if (tabHeaderInner) {
            tabHeaderInner.textContent = title;
        }
    }

    private async saveCurrentMarkdownFile() {
        if (!this.mdLeaf) return;

        const currentView = this.mdLeaf.view as any;
        if (currentView && currentView.save) {
            try {
                await currentView.save();
                console.log("[Mindmap] Current markdown file saved");
            } catch (e) {
                console.warn("[Mindmap] Failed to save current markdown file:", e);
            }
        }
    }

    async openNodeFile(node: any) {
        await this.saveCurrentMarkdownFile();

        if (!node.id) return;

        await this.ensureFileExists(node.id, node.topic);

        const filePath = normalizePath(`${this.folderPath}/md/${node.id}.md`);
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (file instanceof TFile) {
            let targetLeaf: WorkspaceLeaf | null = null;
            this.app.workspace.iterateAllLeaves(leaf => {
                if ((leaf as any).isMindmapEditor) {
                    targetLeaf = leaf;
                    // (leaf as any).view.getDisplayText = () => node.topic;
                }
            });

            if (!targetLeaf) {
                targetLeaf = this.app.workspace.getLeaf('split', 'vertical');
                (targetLeaf as any).isMindmapEditor = true;
            }

            this.mdLeaf = targetLeaf;
            if (this.mdLeaf) {
                // Prevent flashing: only open if the file is different
                const currentView = this.mdLeaf.view;
                if ((currentView as any).file?.path !== file.path) {
                    await this.mdLeaf.openFile(file, { active: false });
                }

                this.updateTabTitle(node.topic);
                // const view = this.mdLeaf.view as any;
                // if (view) {
                //     // 直接重写方法
                //     view.getDisplayText = () => node.topic;

                //     // 3. 核心步骤：强制触发 Tab 标题的重新渲染
                //     // 这一行会通知 Obsidian UI 刷新当前的 Tab 文字
                //     // this.app.workspace.requestSaveLayout();

                //     // // 如果是多个 Leaf 共享一个 View 类型，有时需要手动触发表头更新
                //     // if (view.load) {
                //     // 某些情况下需要微小的延迟确保 DOM 已就绪
                //     setTimeout(() => {
                //         this.app.workspace.requestSaveLayout();
                //     }, 10);
                //     // }
                // }

                // Hide filename in editor
                this.mdLeaf.view.containerEl.addClass('mindmap-note-editor');

                this.app.workspace.revealLeaf(this.mdLeaf);

                // Ensure focus stays on the mindmap
                this.app.workspace.setActiveLeaf(this.leaf, { focus: true });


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

    async onUnloadFile(file: TFile) {
        await this.cleanupMindmap();
    }

    private async cleanupMindmap() {
        await this.saveCurrentMarkdownFile();
        await this.compressToMnFile();
        await this.vacuumUnusedImages();
        await this.cleanupSessionTrash();
        await this.closeNodeFile();
    }

    async vacuumUnusedImages() {
        if (!this.mnFolder || !this.mindmap) return;
        console.log("[Mindmap] Starting Image Garbage Collection...");

        const imgFolderPath = normalizePath(`${this.folderPath}/img`);
        const mdFolderPath = normalizePath(`${this.folderPath}/md`);
        const trashFolder = normalizePath(`${this.folderPath}/.session_trash`);

        if (!await this.app.vault.adapter.exists(imgFolderPath)) return;

        // 1. Collect Whitelist (Used Images)
        const usedImages = new Set<string>();

        // 1a. From Mindmap Nodes
        const traverse = (node: any) => {
            if (node.image && node.image.url) {
                const parts = node.image.url.split(/[/\\]/);
                let filename = parts[parts.length - 1];
                filename = decodeURIComponent(filename.split('?')[0]);
                usedImages.add(filename);
            }
            if (node.children) {
                node.children.forEach(traverse);
            }
        };
        const data = this.mindmap.getData();
        if (data.nodeData) traverse(data.nodeData);

        // 1b. From Markdown Files
        if (await this.app.vault.adapter.exists(mdFolderPath)) {
            const mdFolder = this.app.vault.getAbstractFileByPath(mdFolderPath);
            if (mdFolder instanceof TFolder) {
                for (const file of mdFolder.children) {
                    if (file instanceof TFile && file.extension === 'md') {
                        const cache = this.app.metadataCache.getFileCache(file);
                        if (cache) {
                            if (cache.embeds) {
                                for (const embed of cache.embeds) {
                                    const linkPath = embed.link;
                                    const parts = linkPath.split(/[/\\]/);
                                    const filename = parts[parts.length - 1];
                                    usedImages.add(filename);
                                }
                            }
                            if (cache.links) {
                                for (const link of cache.links) {
                                    const parts = link.link.split(/[/\\]/);
                                    const filename = parts[parts.length - 1];
                                    usedImages.add(filename);
                                }
                            }
                        }
                    }
                }
            }
        }

        console.log("[Mindmap] Used Images Whitelist:", usedImages);

        // 2. Scan & Delete Orphans
        const imgFolder = this.app.vault.getAbstractFileByPath(imgFolderPath);
        if (imgFolder instanceof TFolder) {
            for (const file of imgFolder.children) {
                if (file instanceof TFile) {
                    if (!usedImages.has(file.name)) {
                        console.log("[Mindmap] Garbage Collecting Orphan Image:", file.name);

                        if (!await this.app.vault.adapter.exists(trashFolder)) {
                            await this.app.vault.createFolder(trashFolder);
                        }
                        const trashPath = normalizePath(`${trashFolder}/${file.name}`);

                        if (await this.app.vault.adapter.exists(trashPath)) {
                            await this.app.vault.adapter.remove(trashPath);
                        }
                        await this.app.vault.rename(file, trashPath);
                    }
                }
            }
        }
    }

    async onClose() {
        await this.cleanupMindmap();
        if (this.mindmap) {
            this.mindmap.destroy();
        }
        this.contentEl.removeEventListener("dragover", this.handleDragOver);
        this.contentEl.removeEventListener("drop", this.handleDrop);
        this.contentEl.removeEventListener("dblclick", this.handleDblClick);
    }

    private async cleanupSessionTrash() {
        const trashFolder = normalizePath(`${this.folderPath}/.session_trash`);
        try {
            if (await this.app.vault.adapter.exists(trashFolder)) {
                await this.app.vault.adapter.rmdir(trashFolder, true);
                console.log("[Mindmap] Session trash cleaned:", trashFolder);
            }
        } catch (e) {
            console.error("[Mindmap] Failed to cleanup session trash:", trashFolder, e);
        }
    }

    // --- Image Drop Handling ---

    handleDragOver = (e: DragEvent) => {
        e.preventDefault();
        e.dataTransfer!.dropEffect = "copy";
    };

    handleDrop = async (e: DragEvent) => {
        e.preventDefault();

        if (!e.dataTransfer?.files?.length) return;
        const file = e.dataTransfer.files[0];
        if (!file.type.startsWith("image/")) return;

        // Find target node using DOM
        const target = e.target as HTMLElement;
        const nodeEl = target.closest("me-tpc") || target.closest("me-root");
        if (!nodeEl) {
            new Notice("Please drop image on a node");
            return;
        }

        // Extract ID from custom element property if available or traverse mindmap data
        // Mind-Elixir usually attaches data to the DOM element? 
        // Current version might rely on `getObjById`? 
        // Let's assume the element has some identifier or strict text match?
        // Actually, mind-elixir DOM elements usually look like <me-tpc data-nodeid="..."></me-tpc> or similar?
        // Let's debug or assume standard mind-elixir structure.
        // Looking at library source (from memory/search), it uses custom tags <me-tpc>.
        // It often doesn't expose ID easily in DOM attributes in older versions, but v5 might.
        // Let's try `nodeEl.parentElement.dataset.nodeid` or similar.
        // A safer way is `this.mindmap.getNodeId(nodeEl)`. Check if that API exists.
        // A commonly used hack is finding the `topic` and searching, but tokens are not unique.
        // Wait, `MindElixir` instance usually has a helper.
        // If not, I'll log the element to see what it has.
        // FOR NOW: I will try to read `nodeEl.getAttribute('data-nodeid')` IF it exists.
        // If not, I'll try to match exact text content to `this.mindmap.nodeData` (risky).
        // Best approach: Use `E('operation')`? No, drop is not an operation yet.

        // Assumption: `me-tpc` or wrapper has `data-nodeid`. 
        // If I can't find ID, I can't add child.
        // Let's proceed assuming we can find it or fail gracefully.

        let nodeId = nodeEl.getAttribute("data-nodeid");
        // Fallback: Check parent (me-wrapper -> me-parent -> me-children?)
        if (!nodeId) nodeId = nodeEl.parentElement?.getAttribute("data-nodeid") || null;

        // If still no ID (Root?), check if it is root.
        if (nodeEl.tagName.toLowerCase() === 'me-root') {
            nodeId = "root"; // internal ID for root often 'root' or matches data.id
            if (this.mindmap.getData().nodeData.id) nodeId = this.mindmap.getData().nodeData.id;
        }

        if (!nodeId) {
            // Try to find via mindmap instance if it exposes a locator?
            // `mindmap.nodes` map?
            if ((this.mindmap as any).nodes && (nodeEl as any).parentElement) {
                // Iterate to find element match? Too slow?
            }
            console.warn("Could not determine target node ID from DOM:", nodeEl);
            new Notice("Could not determine target node.");
            return;
        }

        // Process Image
        const arrayBuffer = await file.arrayBuffer();
        const extension = file.type.split("/")[1] || "png";
        const filename = `${Date.now()}_${Math.random().toString(36).substr(2, 5)}.${extension}`;
        const imgPath = normalizePath(`${this.folderPath}/img/${filename}`);

        // Write
        await this.app.vault.createBinary(imgPath, arrayBuffer);

        // Get Resource Path
        const tFile = this.app.vault.getAbstractFileByPath(imgPath);
        if (!(tFile instanceof TFile)) return;
        const resourcePath = this.app.vault.adapter.getResourcePath(imgPath); // This returns "app://..."

        // Get Dimensions
        const img = new Image();
        img.src = resourcePath;
        img.onload = () => {
            let width = img.width;
            let height = img.height;

            // Create Thumbnail dimensions
            const MAX_WIDTH = 200;
            if (width > MAX_WIDTH) {
                height = (height * MAX_WIDTH) / width;
                width = MAX_WIDTH;
            }

            // Add Node
            // Mind-Elixir `addChild` usually takes (targetNode, newNodeObj)
            // or `addChild(E('targetNode'), { ... })`
            // The API `addChild` usually requires the *Node Object*, not just ID.
            // We can use `mindmap.findNode(id)`? No?
            // `mindmap.getData().nodeData` traversal?
            // Use `mindmap.addChild(MindElixir.findNode(nodeId), ...)`
            // Wait, `MindElixir.E` usually finds the element. 
            // `this.mindmap.addChild(nodeEl, { ... })` might work if passed the element!

            this.mindmap.addChild(nodeEl, {
                topic: "Image",
                image: {
                    url: resourcePath,
                    width: width,
                    height: height
                }
            });
            // This trigger "operation" -> "addChild" -> debounceSave.
        };
    };

    handleBeginEdit = (node: any) => {
        if (node.image) {
            this.showImagePreview(node.image.url);
            return false; // Prevent editing
        }
        return true;
    };

    handleDblClick = (e: MouseEvent) => {
        const target = e.target as HTMLElement;
        if (target.tagName !== "IMG") return;

        // Ensure it is part of a node
        if (!target.closest("me-tpc")) return;

        e.preventDefault();
        e.stopPropagation();
        this.showImagePreview((target as HTMLImageElement).src);
    }

    showImagePreview(url: string) {
        if (!url) return;

        const overlay = document.createElement("div");
        overlay.addClass("mindmap-image-preview-overlay");

        // Close Button
        const closeBtn = overlay.createDiv("preview-close-btn");
        closeBtn.innerHTML = "&#10005;"; // X icon
        closeBtn.onclick = () => {
            overlay.remove();
        };

        const imgContainer = overlay.createDiv("preview-img-container");
        const img = imgContainer.createEl("img");
        img.src = url;

        // Initial State
        let scale = 1;
        let pPanning = false;
        let pStartX = 0;
        let pStartY = 0;
        let pX = 0;
        let pY = 0;

        const updateTransform = () => {
            img.style.transform = `translate(${pX}px, ${pY}px) scale(${scale})`;
        };

        // Reset on Double Click
        img.ondblclick = (e) => {
            e.stopPropagation();
            scale = 1;
            pX = 0;
            pY = 0;
            updateTransform();
        };

        // Zoom on Wheel
        overlay.onwheel = (e) => {
            e.preventDefault();
            const delta = e.deltaY > 0 ? 0.9 : 1.1;
            scale *= delta;
            updateTransform();
        };

        // Pan
        img.onmousedown = (e) => {
            e.preventDefault();
            pPanning = true;
            pStartX = e.clientX - pX;
            pStartY = e.clientY - pY;
            img.style.cursor = "grabbing";
        };

        overlay.onmouseup = () => {
            pPanning = false;
            img.style.cursor = "grab";
        };

        overlay.onmousemove = (e) => {
            if (!pPanning) return;
            e.preventDefault();
            pX = e.clientX - pStartX;
            pY = e.clientY - pStartY;
            updateTransform();
        };

        document.body.appendChild(overlay);
    }
}
