import JSZip from "jszip";
import { TFile, Vault, normalizePath } from "obsidian";

export class ZipManager {
    vault: Vault;

    constructor(vault: Vault) {
        this.vault = vault;
    }

    async extractToFolder(zippedFile: TFile, targetFolderName: string) {
        const data = await this.vault.readBinary(zippedFile);
        const zip = await JSZip.loadAsync(data);

        // Ensure target folder exists
        const folderPath = normalizePath(targetFolderName);
        if (!await this.vault.adapter.exists(folderPath)) {
            await this.vault.createFolder(folderPath);
        }

        // Extract files
        for (const [relativePath, zipEntry] of Object.entries(zip.files)) {
            if (zipEntry.dir) {
                const subFolder = normalizePath(`${folderPath}/${relativePath}`);
                if (!await this.vault.adapter.exists(subFolder)) {
                    await this.vault.createFolder(subFolder);
                }
            } else {
                const content = (await zipEntry.async("uint8array")).buffer as ArrayBuffer;
                const filePath = normalizePath(`${folderPath}/${relativePath}`);

                // If file exists, modify; otherwise create
                if (await this.vault.adapter.exists(filePath)) {
                    const file = this.vault.getAbstractFileByPath(filePath);
                    if (file instanceof TFile) {
                        await this.vault.modifyBinary(file, content);
                    }
                } else {
                    await this.vault.createBinary(filePath, content);
                }
            }
        }
    }

    async compressFromFolder(zippedFile: TFile, sourceFolderName: string) {
        const zip = new JSZip();
        const folderPath = normalizePath(sourceFolderName);

        const addFolderToZip = async (currentPath: string, zipRef: JSZip) => {
            const files = await this.vault.adapter.list(currentPath);

            for (const file of files.files) {
                const relativePath = file.substring(folderPath.length + 1);
                const content = await this.vault.adapter.readBinary(file);
                zipRef.file(relativePath, content);
            }

            for (const folder of files.folders) {
                const relativePath = folder.substring(folderPath.length + 1);
                if (relativePath === ".session_trash") continue;

                const subZip = zipRef.folder(relativePath);
                if (subZip) {
                    await addFolderToZip(folder, subZip);
                }
            }
        };

        await addFolderToZip(folderPath, zip);
        const content = (await zip.generateAsync({ type: "uint8array" })).buffer as ArrayBuffer;
        await this.vault.modifyBinary(zippedFile, content);
    }

    async createNewZip(path: string, mapData: any) {
        const zip = new JSZip();
        zip.file("map.json", JSON.stringify(mapData, null, 2));
        zip.folder("md");
        const content = (await zip.generateAsync({ type: "uint8array" })).buffer as ArrayBuffer;
        await this.vault.createBinary(normalizePath(path), content);
    }
}
