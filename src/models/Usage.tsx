import { useState } from 'preact/hooks'
import { History, Trash2 } from 'lucide-preact'
import { modelHub } from '../bridge'
import { Dialog } from '../ui/Dialog'
import { useList, useTask } from '../ui/hooks'

const status = { success: '成功', failed: '失败', cancelled: '已取消' }
const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
const duration = (ms: number) => ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' 秒'

export default function Usage() {
  const { items, error, refresh } = useList(modelHub.usage, 'usagechange')
  const [confirm, setConfirm] = useState(false)
  const [filter, setFilter] = useState('')
  const task = useTask()
  const rows = items.filter(item => !filter || item.name === filter)
  const success = rows.filter(row => row.status === 'success')
  const mean = success.reduce((sum, row) => sum + row.elapsed, 0) / success.length

  return <section class="model-usage">
    <div class="model-heading"><h1>使用记录</h1>
      <button class="toe-outlined" disabled={!items.length} onClick={() => setConfirm(true)}><Trash2 size={14} />清空记录</button>
    </div>
    <p>仅保留本次运行最近 200 次模型调用，不记录输入、回复或密钥。退出应用后自动清除。</p>
    {!items.length ? <div class="model-empty">
      <History size={32} strokeWidth={1.5} />
      <strong>{error || '还没有使用记录'}</strong>
      <p>在问答或工作台使用模型后，可在这里查看调用结果。</p>
    </div> : <>
      <div class="model-stats">
        <div>调用次数<strong>{rows.length}</strong></div>
        <div>成功次数<strong>{success.length}</strong></div>
        <div>平均成功用时<strong>{success.length ? duration(mean) : '—'}</strong></div>
        <select value={filter} aria-label="按渠道筛选" onChange={e => setFilter(e.currentTarget.value)}>
          <option value="">全部渠道</option>
          {[...new Set(items.map(item => item.name))].map(name => <option key={name} value={name}>{name}</option>)}
        </select>
      </div>
      <div class="model-usage-line model-usage-head"><span>时间</span><span>模型与渠道</span><span>动作</span><span>用时</span><span>状态</span></div>
      {rows.map(item => <div class="model-usage-line" key={item.time}>
        <span>{time.format(item.time)}</span>
        <div><strong title={item.model}>{item.model || '自动选择'}</strong><small>{item.name}</small></div>
        <span title={item.action}>{item.action}</span>
        <span>{duration(item.elapsed)}</span>
        <span data-status={item.status}>{status[item.status]}</span>
      </div>)}
    </>}
    {confirm && <Dialog title="清空使用记录？" destructive close={() => setConfirm(false)} busy={task.busy}
      confirm={() => void task.run(modelHub.clearUsage, () => { setFilter(''); setConfirm(false); refresh() })} submit="清空">
      <p>将移除本次运行中的全部调用记录。问答和工作台内容会保留。</p>
      {task.error && <p role="alert">{task.error}</p>}
    </Dialog>}
  </section>
}
