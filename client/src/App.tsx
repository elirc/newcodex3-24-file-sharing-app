import { useMemo, useState } from "react";

type Upload = { id: string; name: string; size: number; progress: number };
type Node = { id: string; name: string; type: "folder" | "file"; size?: number };

const nodes: Node[] = [
  { id: "folder-1", name: "Client Work", type: "folder" },
  { id: "file-1", name: "proposal.pdf", type: "file", size: 1_048_576 }
];

export default function App() {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const usedBytes = useMemo(() => nodes.reduce((sum, node) => sum + (node.size ?? 0), 0) + uploads.reduce((sum, upload) => sum + upload.size, 0), [uploads]);
  const quotaBytes = 5_368_709_120;

  function addUpload(file: File) {
    const upload = { id: crypto.randomUUID(), name: file.name, size: file.size, progress: 0 };
    setUploads((current) => [...current, upload]);
    const timer = window.setInterval(() => {
      setUploads((current) => current.map((item) => item.id === upload.id ? { ...item, progress: Math.min(item.progress + 18, 100) } : item));
    }, 450);
    window.setTimeout(() => window.clearInterval(timer), 3000);
  }

  return (
    <main className="files-shell">
      <header>
        <h1>Files</h1>
        <span>{Math.round((usedBytes / quotaBytes) * 100)}% of quota used</span>
      </header>

      <section className="dropzone" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); Array.from(event.dataTransfer.files).forEach(addUpload); }}>
        <strong>Drop files to upload</strong>
        <span>Presigned uploads keep large files out of the API server.</span>
      </section>

      <section className="grid">
        {nodes.map((node) => (
          <article className="node" key={node.id}>
            <strong>{node.type === "folder" ? "Folder" : "File"}</strong>
            <span>{node.name}</span>
          </article>
        ))}
      </section>

      <aside className="uploads">
        <h2>Uploads</h2>
        {uploads.map((upload) => (
          <div className="upload" key={upload.id}>
            <span>{upload.name}</span>
            <progress max={100} value={upload.progress} />
          </div>
        ))}
      </aside>
    </main>
  );
}
