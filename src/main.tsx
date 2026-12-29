import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { configuration, type Configuration, isToolPanel, onShow, openModelSettings, type ShowEvent } from './bridge'
import { SavePanel } from './vault/SaveButton'
import App from './ui/App'
import Workbench from './ui/Workbench'
import Questions from './ask/Questions'
import { Spinner } from './ui/common'
import { messageFor } from './ui/hooks'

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
  if (!isToolPanel) return <App {...config} />
  if (!event) return <Spinner />
  return <div class="toe-app qa-panel" data-native="true">
    {event.page === 'save' ? <SavePanel source={event.text ?? ''} trigger={event.trigger} />
      : event.page === 'ask' ? <Questions active settings={config.settings} initialSource={event.text}
        actionID={event.actionID} openModels={openModelSettings} />
      : <Workbench active {...config} panel={event} openPreferences={openModelSettings} />}
  </div>
}

render(<Root />, document.getElementById('root')!)
