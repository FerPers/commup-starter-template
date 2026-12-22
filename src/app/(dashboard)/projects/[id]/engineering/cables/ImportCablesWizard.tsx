'use client'

// Importar un listado de cables: el Excel se lee aquí (src/lib/import/cable-parse.ts), la vista previa compara con lo
// cargado sin escribir nada y la importación va por lotes. Lee todas las hojas del archivo que sean listado de cables.

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useId, useState, useTransition } from 'react'
import { useTranslations } from 'next-intl'
import * as XLSX from 'xlsx'
import { importCables, previewCableImport, saveCableIssues, type CableImportResult } from '@/app/actions/import-cables'
import { mergeCounts, runBatches } from '@/lib/import/batches'
import { CABLE_CLASSES, documentFromFile, parseCableSheet, splitCables, type CableRow } from '@/lib/import/cable-parse'
import { Alert, btn, card, input, label, small } from '../../daily/daily-ui'

const BATCH = 400
type Parsed = ReturnType<typeof splitCables> & { sheets: string[] }

export default function ImportCablesWizard({ projectId }: { projectId: string }) {
  const t = useTranslations('CableImport')
  const router = useRouter()
  const ids = { file: useId(), doc: useId() }
  const [doc, setDoc] = useState('')
  const [parsed, setParsed] = useState<Parsed | null>(null)
  const [preview, setPreview] = useState<CableImportResult | null>(null)
  const [result, setResult] = useState<CableImportResult | null>(null)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState(0)
  const [busy, start] = useTransition()

  async function pick(f: File | null) {
    setError(''); setParsed(null); setPreview(null); setResult(null)
    if (!f) return
    try {
      const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' })
      const sheets: string[] = []
      const rows = wb.SheetNames.flatMap(name => {
        const ws = wb.Sheets[name]
        const found = parseCableSheet(XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '', raw: false }), name, ws['!merges'] ?? [])
        if (!found?.length) return []
        sheets.push(name)
        return found
      })
      if (!rows.length) { setError(t('noCables')); return }
      setDoc(documentFromFile(f.name))
      setParsed({ ...splitCables(rows), sheets })
    } catch { setError(t('notExcel')) }
  }

  const send = (action: typeof importCables) => runBatches<CableImportResult>(parsed?.cables ?? [],
    batch => action(projectId, { doc, rows: batch as CableRow[] }), mergeCounts, setProgress, BATCH)

  function check() {
    setError(''); setProgress(0)
    start(async () => {
      const r = await send(previewCableImport)
      if (r.error) setError(r.error); else setPreview(r.result)
    })
  }

  function run() {
    if (!parsed) return
    setError(''); setProgress(0)
    start(async () => {
      try {
        const saved = await saveCableIssues(projectId, doc, parsed.issues)
        if (saved.error) { setError(saved.error); return }
      } catch { setError(t('failed')); return }
      const r = await send(importCables)
      if (r.error) setError(r.error)
      if (r.result) setResult(r.result)
      router.refresh()
    })
  }

  const issueNumbers = new Set(parsed?.issues.map(i => i.number)).size
  const summary = result ?? preview
  return (
    <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: 12 }}>
      {error && <Alert kind="error">{error}</Alert>}
      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
        <div>
          <label htmlFor={ids.file} style={label}>{t('file')}</label>
          <input id={ids.file} type="file" accept=".xlsx,.xls" style={input} disabled={busy} onChange={e => void pick(e.target.files?.[0] ?? null)} />
        </div>
        {parsed && (
          <div>
            <label htmlFor={ids.doc} style={label}>{t('doc')}</label>
            <input id={ids.doc} style={input} maxLength={200} value={doc} disabled={busy || !!result} onChange={e => { setDoc(e.target.value); setPreview(null) }} />
            <p style={{ ...small, margin: '4px 0 0' }}>{t('docHint')}</p>
          </div>
        )}
      </div>

      {parsed && (
        <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-body)' }}>
          <p style={{ margin: 0 }}><strong>{t('found', { n: parsed.cables.length })}</strong> · {t('sheets', { list: parsed.sheets.join(', ') })}</p>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {CABLE_CLASSES.map(c => ({ c, n: parsed.cables.filter(x => x.cable_class === c).length })).filter(x => x.n > 0)
              .map(({ c, n }) => <li key={c}>{t(`class.${c}`)}: {n}</li>)}
          </ul>
          {issueNumbers > 0 && <p style={{ margin: '8px 0 0', color: 'var(--warning-700)' }}>⚠ {t('willHold', { n: issueNumbers })}</p>}
          {parsed.identical > 0 && <p style={{ ...small, margin: '4px 0 0' }}>{t('identical', { n: parsed.identical })}</p>}
        </div>
      )}

      {summary && (
        <div role="status">
          <Alert kind={result && !summary.errors.length ? 'ok' : 'warn'}>
            {t(result ? 'done' : 'previewResult', { created: summary.created, updated: summary.updated, unchanged: summary.unchanged })}
          </Alert>
          <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 'var(--text-sm)', color: 'var(--text-body)' }}>
            <li>{t('ends', { n: summary.linkedEnds })}</li>
            {summary.placed > 0 && <li>{t('placed', { n: summary.placed })}</li>}
            {summary.inGeneral > 0 && <li>{t('inGeneral', { n: summary.inGeneral })}</li>}
            {!result && summary.newTypes > 0 && <li>{t('newTypes')}</li>}
            {summary.conflicts > 0 && <li style={{ color: 'var(--warning-700)' }}>{t('conflicts', { n: summary.conflicts })}</li>}
            {summary.errors.length > 0 && <li style={{ color: 'var(--danger-700)' }}>{t('rowErrors', { n: summary.errors.length, reason: summary.errors[0].reason })}</li>}
          </ul>
        </div>
      )}

      {parsed && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {result ? <Link href={`/projects/${projectId}/tags?kind=cable`} style={btn('primary')}>{t('toList')}</Link>
            : preview ? <button type="button" style={btn('primary', busy)} disabled={busy} onClick={run}>{busy ? t('importing') : t('import', { n: preview.created + preview.updated })}</button>
              : <button type="button" style={btn('primary', busy || !doc.trim())} disabled={busy || !doc.trim()} onClick={check}>{busy ? t('checking') : t('preview')}</button>}
          {busy && progress > 0 && <span style={small}>{progress} / {parsed.cables.length}</span>}
        </div>
      )}
    </div>
  )
}
