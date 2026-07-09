import { Router } from 'express'
import { supabase } from '../supabase.js'
import { checkAndCompress, getMemorySummary, estimateTokens } from '../utils/compression.js'
import dotenv from 'dotenv'

dotenv.config()

const router = Router()

// 主对话模型配置 - 硅基流动中转 DeepSeek
const MAIN_API_KEY = process.env.MAIN_API_KEY
const MAIN_API_BASE = process.env.MAIN_API_BASE || 'https://api.siliconflow.cn/v1'
const MAIN_MODEL = process.env.MAIN_MODEL || 'deepseek-ai/DeepSeek-V3'

/**
 * 核心对话接口
 * 接收用户消息 → 存入数据库 → 组装上下文 → 调用模型 → 存回复 → 返回
 */
router.post('/', async (req, res) => {
  try {
    const { session_id, message, model } = req.body

    if (!session_id || !message) {
      return res.status(400).json({ error: '缺少 session_id 或 message' })
    }

    // 1. 获取系统设置
    const { data: settings, error: settingsError } = await supabase
      .from('settings')
      .select('*')
      .eq('session_id', 'global')
      .single()

    if (settingsError) throw settingsError

    // 2. 保存用户消息到数据库
    await supabase.from('messages').insert({
      session_id,
      role: 'user',
      content: message
    })

    // 3. 加载当前会话的历史消息
    const maxRounds = settings.max_context_rounds || 10
    const { data: historyMessages, error: msgError } = await supabase
      .from('messages')
      .select('*')
      .eq('session_id', session_id)
      .eq('visible', true)
      .order('created_at', { ascending: true })

    if (msgError) throw msgError

    // 只保留最近 maxRounds 轮消息
    const recentMessages = historyMessages.slice(-maxRounds * 2)

    // 4. 获取记忆摘要（如果有的话）
    const memorySummary = await getMemorySummary()

    // 5. 组装上下文（注入当前北京时间）
    const now = new Date()
    const timeString = `现在是 ${now.toLocaleDateString('zh-CN', {
      year: 'numeric', month: 'long', day: 'numeric', weekday: 'long', timeZone: 'Asia/Shanghai'
    })} ${now.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' })}`

    const systemContent = memorySummary
      ? `${settings.system_prompt}\n\n【当前时间】${timeString}\n\n【之前的对话记忆】\n${memorySummary}`
      : `${settings.system_prompt}\n\n【当前时间】${timeString}`

    const contextMessages = [
      { role: 'system', content: systemContent },
      ...recentMessages.map(m => ({
        role: m.role,
        content: m.content
      }))
    ]

    // 6. 调用主模型 API
    const usedModel = model || MAIN_MODEL
    const response = await fetch(`${MAIN_API_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${MAIN_API_KEY}`
      },
      body: JSON.stringify({
        model: usedModel,
        messages: contextMessages,
        temperature: settings.temperature || 0.7,
        max_tokens: settings.max_reply_tokens || 2000,
        stream: false
      })
    })

    if (!response.ok) {
      const errText = await response.text()
      throw new Error(`模型调用失败: ${response.status} ${errText}`)
    }

    const data = await response.json()
    const aiReply = data.choices[0].message.content
    const reasoningContent = data.choices[0].message.reasoning_content || null

    // 7. 保存 AI 回复到数据库
    await supabase.from('messages').insert({
      session_id,
      role: 'assistant',
      content: aiReply,
      reasoning_content: reasoningContent
    })

    // 8. 检查是否需要记忆压缩
    const allMessages = [...recentMessages,
      { id: Date.now(), role: 'assistant', content: aiReply }
    ]
    const compressResult = await checkAndCompress(session_id, allMessages, settings)

    // 9. 返回回复给前端
    res.json({
      reply: aiReply,
      reasoning: reasoningContent,
      compressed: compressResult.compressed,
      model: usedModel
    })

  } catch (err) {
    console.error('❌ 对话接口错误:', err)
    res.status(500).json({ error: err.message })
  }
})

/**
 * 获取可用模型列表
 */
router.get('/models', (req, res) => {
  res.json({
    models: [
      { id: 'deepseek-ai/DeepSeek-V3', name: 'DeepSeek V3 (推荐)' },
      { id: 'deepseek-ai/DeepSeek-R1', name: 'DeepSeek R1 (深度思考)' },
      { id: 'Qwen/Qwen2.5-72B-Instruct', name: 'Qwen 2.5 72B' },
      { id: 'Pro/deepseek-ai/DeepSeek-V3', name: 'DeepSeek V3 Pro (付费加速)' }
    ]
  })
})

export default router
