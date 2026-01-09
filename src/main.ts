import { Plugin, TFile, WorkspaceLeaf, Modal, TextComponent, ButtonComponent, normalizePath, PluginSettingTab, Setting, App } from "obsidian";
import { MindmapView, VIEW_TYPE_MINDMAP } from "./view";
import { ZipManager } from "./zipManager";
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

        const zipManager = new ZipManager(this.app.vault);

        this.registerView(
            VIEW_TYPE_MINDMAP,
            (leaf) => new MindmapView(leaf, this.settings)
        );

        this.registerExtensions(["mn"], VIEW_TYPE_MINDMAP);

        (this as any).addRibbonIcon("create-new", "Create New MindNote", () => {
            this.promptForNewMindmap(zipManager);
        });

        (this as any).addCommand({
            id: 'create-new-mindnote',
            name: 'Create New MindNote',
            callback: () => {
                this.promptForNewMindmap(zipManager);
            }
        });

        this.addSettingTab(new CompressedMindmapSettingTab(this.app, this));

        this.registerEvent(
            this.app.workspace.on("file-menu", (menu, file) => {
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

    async promptForNewMindmap(zipManager: ZipManager) {
        new NewMindmapModal(this.app, async (name: string) => {
            const fileName = name.endsWith('.mn') ? name : `${name}.mn`;
            const fullPath = normalizePath(fileName);

            const defaultData = MindElixir.new(name);
            await zipManager.createNewZip(fullPath, defaultData);

            const file = this.app.vault.getAbstractFileByPath(fullPath);
            if (file instanceof TFile) {
                this.activateView(file);
            }
        }).open();
    }

    async activateView(file: TFile) {
        const { workspace } = this.app;

        let leaf: WorkspaceLeaf | null = null;
        const leaves = workspace.getLeavesOfType(VIEW_TYPE_MINDMAP);

        if (leaves.length > 0) {
            leaf = leaves[0];
        } else {
            leaf = workspace.getLeaf(false);
            if (leaf) {
                await leaf.setViewState({
                    type: VIEW_TYPE_MINDMAP,
                    active: true,
                });
            }
        }

        if (leaf && leaf.view instanceof MindmapView) {
            workspace.revealLeaf(leaf);
            await leaf.openFile(file);
        }
    }

    onunload() {
        // Cleanup views if necessary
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
