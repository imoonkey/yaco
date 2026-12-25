export function PdfPreview({ src }: { src: string }) {
  return (
    <iframe
      src={src}
      title="PDF preview"
      className="w-full h-full"
      style={{ border: 'none', backgroundColor: 'var(--sol-editor-bg)' }}
    />
  )
}
