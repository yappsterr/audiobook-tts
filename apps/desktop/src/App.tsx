import { Link, Route, Routes } from 'react-router-dom'
import LibraryPage from './pages/LibraryPage'
import ImportPage from './pages/ImportPage'
import BookPage from './pages/BookPage'
import ChapterPage from './pages/ChapterPage'

export default function App() {
  return (
    <>
      <div className="nav">
        <strong>audiobook-tts</strong>
        <span className="muted">MVP</span>
        <div style={{ flex: 1 }} />
        <Link to="/">Library</Link>
        <Link to="/import">Import</Link>
      </div>

      <div className="container">
        <Routes>
          <Route path="/" element={<LibraryPage />} />
          <Route path="/import" element={<ImportPage />} />
          <Route path="/books/:bookId" element={<BookPage />} />
          <Route path="/books/:bookId/chapters/:chapterId" element={<ChapterPage />} />
        </Routes>
      </div>
    </>
  )
}
