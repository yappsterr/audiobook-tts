import { Link } from 'react-router-dom'

export default function LandingPage() {
  return (
    <div
      style={{
        width: '100vw',
        marginLeft: 'calc(50% - 50vw)',
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 18,
        boxSizing: 'border-box',
      }}
    >
      <div className="card" style={{ maxWidth: 720, width: '100%' }}>
        <div style={{ padding: 14, textAlign: 'center' }}>
          <div className="badge" style={{ display: 'inline-block' }}>
            audiobook-tts
          </div>

          <h1 style={{ margin: '10px 0 6px 0' }}>Audiobook TTS</h1>

          <p className="muted" style={{ margin: 0 }}>
            {'Library -> Book -> Chapter -> Pipeline -> LLM plan.'}
          </p>

          <div className="row" style={{ justifyContent: 'center', marginTop: 14, gap: 10 }}>
            <Link to="/books">
              <button>Open Library</button>
            </Link>

            <Link to="/books?import=1">
              <button className="secondary">Import Book</button>
            </Link>

            <Link to="/monitor">
              <button className="secondary">Analysis Monitor</button>
            </Link>
          </div>

          <p className="small muted" style={{ marginTop: 14 }}>
            Chapter importing is done inside a Chapter page.
          </p>
        </div>
      </div>
    </div>
  )
}
