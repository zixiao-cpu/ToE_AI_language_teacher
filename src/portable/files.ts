import { aborted, deviceCall, embedded } from './device'

export const noteLimit = 2 * 1024 * 1024
const imageLimit = 12 * 1024 * 1024

function choose(accept: string, signal?: AbortSignal): Promise<File | null> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted())
    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = accept
    let fallback: ReturnType<typeof setTimeout> | undefined
    function cleanup() {
      picker.onchange = picker.oncancel = null
      signal?.removeEventListener('abort', stop)
      window.removeEventListener('focus', refocus)
      clearTimeout(fallback)
    }
    function stop() { cleanup(); reject(aborted()) }
    function done() {
      cleanup()
      resolve(picker.files?.[0] ?? null)
    }
    // Older WebViews send focus but no cancel event after dismissing a picker.
    function refocus() { fallback = setTimeout(done, 500) }
    if (!('oncancel' in picker)) window.addEventListener('focus', refocus, { once: true })
    signal?.addEventListener('abort', stop, { once: true })
    picker.onchange = done
    picker.oncancel = done
    picker.click()
  })
}

export function validateImage(image: string) {
  const prefix = /^data:image\/(png|jpeg|webp);base64,/.exec(image)
  if (!prefix || image.length - prefix[0].length > imageLimit * 4 / 3 || image.length <= prefix[0].length) {
    throw new Error('请选择 12 MB 以内的 PNG、JPEG 或 WebP 图片。')
  }
  return image
}

export async function pickImage(signal: AbortSignal, file?: File) {
  if (!file && embedded) {
    const data = await deviceCall<string | null>('pickImage', {}, signal)
    if (!data) throw aborted()
    return validateImage(data)
  }
  const picked = file ?? await choose('image/png,image/jpeg,image/webp', signal)
  if (!picked || signal.aborted) throw aborted()
  if (picked.size > imageLimit) throw new Error('请选择 12 MB 以内的图片。')
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('无法读取图片，请重新选择。'))
    reader.readAsDataURL(picked)
  })
  if (signal.aborted) throw aborted()
  return validateImage(data)
}

export async function importNote() {
  if (embedded) return deviceCall<{ name: string; body: string } | null>('import')
  const file = await choose('.md,.markdown,text/markdown')
  if (!file) return null
  if (!/\.(md|markdown)$/i.test(file.name) || file.size > noteLimit) throw new Error('请选择 2 MB 以内的 Markdown 文件。')
  try {
    const body = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    if (body.includes('\0')) throw new Error()
    return { name: file.name, body }
  } catch { throw new Error('无法读取文件，请使用 UTF-8 编码的 Markdown 纯文本。') }
}

export async function exportNote(name: string, body: string) {
  if (embedded) return deviceCall<boolean>('export', { name, body })
  const url = URL.createObjectURL(new Blob([body], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
  return true
}
