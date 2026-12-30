import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { configuration, type Configuration, isToolPanel, onShow, openModelSettings, type ShowEvent } from './bridge'
import { SavePanel } from './vault/SaveButton'
import { embedded } from './portable/device'
import { retireKeys } from './portable/models'
import { FolderDialog } from './portable/VaultTools'
import App from './ui/App'
import Workbench from './ui/Workbench'
import Questions from './ask/Questions'
import { Spinner } from './ui/common'
import { messageFor } from './ui/hooks'
import './portable/layout.css'

function Root() {
  const [event, setEvent] = useState<ShowEvent>()
  const [config, setConfig] = useState<Configuration>()
  const [error, setError] = useState('')
  function load() {
    setError('')
    configuration().then(setConfig, e => setError(messageFor(e)))
  }
  useEffect(() => {
    if (!isToolPanel) return load()
    return onShow(next => {
      if (next.text !== undefined) setEvent(next)
      load()
    })
  }, [])
  if (error || !config) return <div class="toe-app toe-loading">
    {error ? <><p role="alert">{error}</p><button class="toe-primary" onClick={load}>重新加载</button></> : <Spinner />}
  </div>
  if (!isToolPanel) return <><App {...config} /><FolderDialog /></>
  if (!event) return <Spinner />
  return <div class="toe-app qa-panel" data-native="true">
    {event.page === 'save' ? <SavePanel source={event.text ?? ''} trigger={event.trigger} />
      : event.page === 'ask' ? <Questions active actions={config.actions} settings={config.settings} initialSource={event.text}
        actionID={event.actionID} openModels={openModelSettings} />
      : <Workbench active {...config} panel={event} openPreferences={openModelSettings} />}
  </div>
}

if (embedded) void retireKeys().catch(() => {})
if (import.meta.env.MODE === 'portable' && !embedded && 'serviceWorker' in navigator && location.protocol !== 'file:') {
  void navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).catch(() => {
    console.warn('离线缓存不可用，仍可在线使用。')
  })
}

render(<Root />, document.getElementById('root')!)
