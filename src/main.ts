import { Plugin, TFile, TFolder, WorkspaceLeaf, Modal, TextComponent, ButtonComponent, normalizePath, PluginSettingTab, Setting, App, TAbstractFile, Notice, Editor, MarkdownView } from "obsidian";
import { MindmapView, VIEW_TYPE_MINDMAP } from "./view";
import MindElixir from "mind-elixir";

export interface CompressedMindmapSettings {
    direction: number;
    theme: string;
    horizontalGap: number;  // --node-gap-x
    verticalGap: number;    // --node-gap-y
    mainHorizontalGap: number; // --main-gap-x
    mainVerticalGap: number;   // --main-gap-y
    topicPadding: number;   // --topic-padding
    nodeRadius: number;     // --main-radius
    rootRadius: number;     // --root-radius
    lineWidth: number;      // stroke-width of lines
}

const DEFAULT_SETTINGS: CompressedMindmapSettings = {
    direction: 2, // MindElixir.SIDE
    theme: "primary",
    horizontalGap: 65,
    verticalGap: 10,
    mainHorizontalGap: 30,
    mainVerticalGap: 15,
    topicPadding: 10,
    nodeRadius: 3,
    rootRadius: 5,
    lineWidth: 2,
}

export default class CompressedMindmapPlugin extends Plugin {
    settings!: CompressedMindmapSettings;

    async onload() {
        await this.loadSettings();

        this.registerView(
            VIEW_TYPE_MINDMAP,
            (leaf) => new MindmapView(leaf, this.settings)
        );

        this.registerExtensions(["mn"], VIEW_TYPE_MINDMAP);

        (this as any).addRibbonIcon("create-new", "Create New MindNote", () => {
            this.promptForNewMindmap();
        });

        (this as any).addCommand({
            id: 'create-new-mindnote',
            name: 'Create New MindNote',
            callback: () => {
                this.promptForNewMindmap();
            }
        });

        this.addSettingTab(new CompressedMindmapSettingTab(this.app, this));

        this.registerEvent(
            this.app.workspace.on("file-menu", (menu, file) => {
                console.log("[MindNote] file-menu triggered for:", file.name, "type:", file.constructor.name);
                if (file instanceof TFile && file.extension === "mn") {
                    menu.addItem((item) => {
                        item
                            .setTitle("Open as Mindmap")
                            .setIcon("document")
                            .onClick(async () => {
                                this.activateView(file);
                            });
                    });
                }
                if (file instanceof TFolder && file.name.endsWith('.mn')) {
                    console.log("[MindNote] Adding folder menu item for:", file.name);
                    menu.addItem((item) => {
                        item
                            .setTitle("Open as Mindmap")
                            .setIcon("document")
                            .onClick(async () => {
                                const mapFile = this.app.vault.getAbstractFileByPath(`${file.path}/map.mn`);
                                if (mapFile instanceof TFile) {
                                    this.activateView(mapFile);
                                } else {
                                    new Notice("map.mn not found in folder");
                                }
                            });
                    });
                }
            })
        );

        this.registerEvent(
            (this.app.workspace as any).on("editor-paste", async (evt: ClipboardEvent, editor: Editor, view: MarkdownView) => {
                await this.handlePaste(evt, editor, view);
            })
        );

        this.registerEvent(
            (this.app.workspace as any).on("editor-drop", async (evt: DragEvent, editor: Editor, view: MarkdownView) => {
                await this.handleDrop(evt, editor, view);
            })
        );
    }

    async loadSettings() {
        this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    }

    async saveSettings() {
        await this.saveData(this.settings);
        // Update any active views
        this.app.workspace.getLeavesOfType(VIEW_TYPE_MINDMAP).forEach(leaf => {
            if (leaf.view instanceof MindmapView) {
                leaf.view.updateSettings(this.settings);
            }
        });
    }

    async promptForNewMindmap() {
        new NewMindmapModal(this.app, async (name: string) => {
            const folderName = name.endsWith('.mn') ? name : `${name}.mn`;
            const folderPath = normalizePath(folderName);

            await this.app.vault.createFolder(folderPath);

            const mdFolderPath = normalizePath(`${folderPath}/md`);
            const imgFolderPath = normalizePath(`${folderPath}/img`);
            await this.app.vault.createFolder(mdFolderPath);
            await this.app.vault.createFolder(imgFolderPath);

            const defaultData = MindElixir.new(name);
            const mapFilePath = normalizePath(`${folderPath}/map.mn`);
            await this.app.vault.create(mapFilePath, JSON.stringify(defaultData, null, 2));

            const mapFile = this.app.vault.getAbstractFileByPath(mapFilePath);
            if (mapFile instanceof TFile) {
                this.activateView(mapFile);
            }
        }).open();
    }

    async activateView(file: TFile) {
        console.log("[MindNote] activateView called for:", file.path);
        const { workspace } = this.app;

        let leaf: WorkspaceLeaf | null = null;
        const leaves = workspace.getLeavesOfType(VIEW_TYPE_MINDMAP);
        console.log("[MindNote] Existing leaves:", leaves.length);

        if (leaves.length > 0) {
            leaf = leaves[0];
            console.log("[MindNote] Using existing leaf");
        } else {
            leaf = workspace.getLeaf(false);
            console.log("[MindNote] Created new leaf:", leaf);
        }

        if (leaf) {
            console.log("[MindNote] Opening file:", file.path);
            await leaf.openFile(file);
            workspace.revealLeaf(leaf);
        } else {
            console.log("[MindNote] Failed to create leaf");
        }
    }

    onunload() {
        // Cleanup views if necessary
    }

    private isMindNoteContext(view: MarkdownView): boolean {
        if (!view || !view.file) return false;
        const file = view.file;
        const parent = file.parent;
        const grandparent = parent?.parent;

        if (!parent || !grandparent) return false;

        return parent.name === 'md' && grandparent.name.endsWith('.mn');
    }

    private async saveImage(file: File, view: MarkdownView): Promise<string> {
        // We can safely assume view.file and its parents exist because checked in isMindNoteContext
        if (!view.file || !view.file.parent || !view.file.parent.parent) {
            throw new Error("Invalid MindNote context");
        }

        const mnFolder = view.file.parent.parent.path;
        const imgFolder = normalizePath(`${mnFolder}/img`);

        if (!(await this.app.vault.adapter.exists(imgFolder))) {
            await this.app.vault.createFolder(imgFolder);
        }

        const arrayBuffer = await file.arrayBuffer();

        let fileName = file.name;
        // Basic sanitization
        fileName = fileName.replace(/[\\/:*?"<>|]/g, '-');

        let targetPath = normalizePath(`${imgFolder}/${fileName}`);

        let counter = 1;
        while (await this.app.vault.adapter.exists(targetPath)) {
            const nameParts = fileName.split('.');
            const ext = nameParts.pop();
            const baseName = nameParts.join('.');
            targetPath = normalizePath(`${imgFolder}/${baseName}_${counter}.${ext}`);
            counter++;
        }

        await this.app.vault.createBinary(targetPath, arrayBuffer);

        // Return path for link generation
        return targetPath;
    }

    async handlePaste(evt: ClipboardEvent, editor: Editor, view: MarkdownView) {
        if (!this.isMindNoteContext(view)) return;

        const files = evt.clipboardData?.files;
        if (!files || files.length === 0) return;

        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            if (file.type.startsWith('image/')) {
                evt.preventDefault();
                const storedPath = await this.saveImage(file, view);

                const tfile = this.app.vault.getAbstractFileByPath(storedPath);
                if (tfile instanceof TFile && view.file) {
                    const link = this.app.fileManager.generateMarkdownLink(tfile, view.file.path);
                    editor.replaceSelection('!' + link);
                }
            }
        }
    }

    async handleDrop(evt: DragEvent, editor: Editor, view: MarkdownView) {
        if (!this.isMindNoteContext(view)) return;

        const files = evt.dataTransfer?.files;
        if (!files || files.length === 0) return;

        // Only handle if it contains images
        let hasImage = false;
        for (let i = 0; i < files.length; i++) {
            if (files[i].type.startsWith('image/')) {
                hasImage = true;
                break;
            }
        }

        if (!hasImage) return;

        // Verify we are dropping into the editor
        // (The event is on workspace, but the view passed is the target)

        evt.preventDefault();

        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            if (file.type.startsWith('image/')) {
                const storedPath = await this.saveImage(file, view);
                const tfile = this.app.vault.getAbstractFileByPath(storedPath);
                if (tfile instanceof TFile && view.file) {
                    const link = this.app.fileManager.generateMarkdownLink(tfile, view.file.path);
                    // Using replaceSelection at current cursor. 
                    // Enhancing this to drop at coordinates is out of scope for now, 
                    // drag and drop usually focuses editor where dropped anyway.
                    editor.replaceSelection('!' + link);
                }
            }
        }
    }
}

class NewMindmapModal extends Modal {
    name: string = "";
    onSubmit: (name: string) => void;

    constructor(app: App, onSubmit: (name: string) => void) {
        super(app);
        this.onSubmit = onSubmit;
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.createEl("h2", { text: "Create New MindNote" });

        const nameInput = new TextComponent(contentEl);
        nameInput.setPlaceholder("Enter mindnote name...");
        nameInput.onChange((value: string) => {
            this.name = value;
        });

        const submitBtn = new ButtonComponent(contentEl);
        submitBtn.setButtonText("Create").setCta().onClick(() => {
            if (this.name.trim()) {
                this.close();
                this.onSubmit(this.name.trim());
            }
        });
    }

    onClose() {
        const { contentEl } = this;
        contentEl.empty();
    }
}

class CompressedMindmapSettingTab extends PluginSettingTab {
    plugin: CompressedMindmapPlugin;

    constructor(app: App, plugin: CompressedMindmapPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display(): void {
        const { containerEl } = this;

        containerEl.empty();

        containerEl.createEl('h2', { text: 'Mindmap Settings' });

        new Setting(containerEl)
            .setName('Theme')
            .setDesc('Select the mindmap theme')
            .addDropdown(dropdown => dropdown
                .addOption("primary", "Primary (Light)")
                .addOption("dark", "Dark")
                .setValue(this.plugin.settings.theme)
                .onChange(async (value) => {
                    this.plugin.settings.theme = value;
                    await this.plugin.saveSettings();
                }));


        new Setting(containerEl)
            .setName('Default Direction')
            .setDesc('How the mindmap expands from the root node')
            .addDropdown(dropdown => dropdown
                .addOption("0", "Left")
                .addOption("1", "Right")
                .addOption("2", "Both Sides")
                .setValue(String(this.plugin.settings.direction))
                .onChange(async (value) => {
                    this.plugin.settings.direction = Number(value);
                    await this.plugin.saveSettings();
                }));

        containerEl.createEl('h3', { text: 'Layout Settings' });

        new Setting(containerEl)
            .setName('Horizontal Gap (Node)')
            .setDesc('Horizontal distance between parent and child nodes (--node-gap-x)')
            .addText(text => text
                .setPlaceholder('65')
                .setValue(String(this.plugin.settings.horizontalGap))
                .onChange(async (value) => {
                    this.plugin.settings.horizontalGap = Number(value) || 65;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Vertical Gap (Node)')
            .setDesc('Vertical distance between sibling nodes (--node-gap-y)')
            .addText(text => text
                .setPlaceholder('10')
                .setValue(String(this.plugin.settings.verticalGap))
                .onChange(async (value) => {
                    this.plugin.settings.verticalGap = Number(value) || 10;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Horizontal Gap (Main Branch)')
            .setDesc('Horizontal margin for main branches (--main-gap-x)')
            .addText(text => text
                .setPlaceholder('30')
                .setValue(String(this.plugin.settings.mainHorizontalGap))
                .onChange(async (value) => {
                    this.plugin.settings.mainHorizontalGap = Number(value) || 30;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Vertical Gap (Main Branch)')
            .setDesc('Vertical margin for main branches (--main-gap-y)')
            .addText(text => text
                .setPlaceholder('15')
                .setValue(String(this.plugin.settings.mainVerticalGap))
                .onChange(async (value) => {
                    this.plugin.settings.mainVerticalGap = Number(value) || 15;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Topic Padding')
            .setDesc('Internal padding of nodes (--topic-padding)')
            .addText(text => text
                .setPlaceholder('10')
                .setValue(String(this.plugin.settings.topicPadding))
                .onChange(async (value) => {
                    this.plugin.settings.topicPadding = Number(value) || 10;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Node Radius')
            .setDesc('Border radius for child nodes (--main-radius)')
            .addText(text => text
                .setPlaceholder('3')
                .setValue(String(this.plugin.settings.nodeRadius))
                .onChange(async (value) => {
                    this.plugin.settings.nodeRadius = Number(value) || 3;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Root Node Radius')
            .setDesc('Border radius for root node (--root-radius)')
            .addText(text => text
                .setPlaceholder('5')
                .setValue(String(this.plugin.settings.rootRadius))
                .onChange(async (value) => {
                    this.plugin.settings.rootRadius = Number(value) || 5;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Line Width')
            .setDesc('Thickness of the lines connecting nodes')
            .addText(text => text
                .setPlaceholder('2')
                .setValue(String(this.plugin.settings.lineWidth))
                .onChange(async (value) => {
                    this.plugin.settings.lineWidth = Number(value) || 2;
                    await this.plugin.saveSettings();
                }));
    }
}
