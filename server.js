import express from 'express'
import cors from 'cors'
import dotenv from 'dotenv'
import sessionsRouter from './src/routes/sessions.js'
import messagesRouter from './src/routes/messages.js'
import settingsRouter from './src/routes/settings.js'
import chatRouter from './src/routes/chat.js'

dotenv.config()

const app = express()
const PORT = process.env.PORT || 3001

// 中间件
app.use(cors())
app.use(express.json({ limit: '10mb' }))

// 健康检查接口（部署后用来验证服务是否正常）
app.get('/health', (req, res) => {
  res.json({ status: 'ok', message: 'Bunny Home 后端服务运行中 🐰' })
})

// API 路由
app.use('/api/sessions', sessionsRouter)
app.use('/api/messages', messagesRouter)
app.use('/api/settings', settingsRouter)
app.use('/api/chat', chatRouter)

// 启动服务
app.listen(PORT, () => {
  console.log(`🐰 Bunny Home 后端已启动: http://localhost:${PORT}`)
})
