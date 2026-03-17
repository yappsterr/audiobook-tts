import { Navigate, Route, Routes } from 'react-router-dom'

import LandingPage from './pages/LandingPage'
import LibraryPage from './pages/LibraryPage'
import BookPage from './pages/BookPage'
import ChapterPage from './pages/ChapterPage'
import AnalysisMonitorPage from './pages/AnalysisMonitorPage'
import { NotificationProvider } from './components/Notifications'

export default function App() {
  return (
    <NotificationProvider>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/books" element={<LibraryPage />} />
        <Route path="/monitor" element={<AnalysisMonitorPage />} />
        <Route path="/books/:bookId" element={<BookPage />} />
        <Route path="/books/:bookId/chapters/:chapterId" element={<ChapterPage />} />
        <Route path="/import" element={<Navigate to="/books?import=1" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </NotificationProvider>
  )
}
