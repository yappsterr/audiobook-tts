import { Navigate, Route, Routes } from 'react-router-dom'

import LandingPage from './pages/LandingPage'
import LibraryPage from './pages/LibraryPage'
import BookPage from './pages/BookPage'
import ChapterPage from './pages/ChapterPage'

export default function App() {
  return (
    <Routes>
      {/* Landing */}
      <Route path="/" element={<LandingPage />} />

      {/* Library */}
      <Route path="/books" element={<LibraryPage />} />

      {/* Book + Chapter */}
      <Route path="/books/:bookId" element={<BookPage />} />
      <Route path="/books/:bookId/chapters/:chapterId" element={<ChapterPage />} />

      {/* Back-compat: if anything links to /import, send it to library import */}
      <Route path="/import" element={<Navigate to="/books?import=1" replace />} />

      {/* Fallback */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
