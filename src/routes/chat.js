import { Router } from 'express'
import { supabase } from '../supabase.js'
import { checkAndCompress, getMemorySummary, estimateTokens } from '../utils/compression.js'
import dotenv from 'dotenv'

dotenv.config()

const router = Router()

// 主对话模型配置
const MAIN_API_KEY = process.env.MAIN_API_KEY
const MAIN_API_BASE = process.env.MAIN_API_BASE || 'https://api.siliconflow.cn/v1'
const MAIN_MODEL = process.env.MAIN_MODEL || 'deepseek-ai/DeepSeek-V3'

/**
 * 核心对话接口
 * 支持 stream: true 走 SSE 流式，stream: false 走普通 JSON
 */
router.post('/', async (req, res) => {
  const { session_id, message, model, stream } = req.body

  if (!session_id || !message) {
    return res.status(400).json({ error: '缺少 session_id 或 message' })
  }

  if (stream) {
    return handleStreamChat(req, res)
  }
  return handleNormalChat(req, res)
})

/**
 * 流式对话处理
 */
async function handleStreamChat(req, res) {
  const { session_id, message, model } = req.body

  // 设置 SSE 响应头
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  })

  // 错误时用 SSE 格式收尾
  const sendSSEError = (errMsg) => {
    res.write(`data: ${JSON.stringify({ type: 'error', content: errMsg })}\n\n`)
    res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`)
    res.end()
  }

  try {
    // 1. 获取系统设置
    const { data: settings, error: settingsError } = await supabase
      .from('settings')
      .select('*')
      .eq('session_id', 'global')
      .single()

    if (settingsError) throw settingsError

    // 2. 保存用户消息
    await supabase.from('messages').insert({
      session_id,
      role: 'user',
      content: message
    })

    // 3. 加载历史消息
    const maxRounds = settings.max_context_rounds || 10
    const { data: historyMessages, error: msgError } = await supabase
      .from('messages')
      .select('*')
      .eq('session_id', session_id)
      .eq('visible', true)
      .order('created_at', { ascending: true })

    if (msgError) throw msgError

    const recentMessages = historyMessages.slice(-maxRounds * 2)

    // 4. 获取记忆摘要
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

    // 6. 调用模型 API（流式）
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
        stream: true
      })
    })

    if (!response.ok) {
      const errText = await response.text()
      throw new Error(`模型调用失败: ${response.status} ${errText}`)
    }

    // 7. 解析流式响应，翻译成统一 SSE 格式
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let sseBuffer = ''
    let aiReply = ''
    let reasoningContent = ''

    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      sseBuffer += decoder.decode(value, { stream: true })
      const lines = sseBuffer.split('\n')
      sseBuffer = lines.pop() // 保留最后一个不完整的行

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue
        const dataStr = line.slice(6).trim()
        if (!dataStr || dataStr === '[DONE]') continue

        try {
          const parsed = JSON.parse(dataStr)
          const delta = parsed.choices?.[0]?.delta || {}

          // 正文片段
          if (delta.content) {
            aiReply += delta.content
            res.write(`data: ${JSON.stringify({ type: 'text', content: delta.content })}\n\n`)
          }

          // 思考过程片段（如果有）
          if (delta.reasoning_content || delta.reasoning) {
            const reasoning = delta.reasoning_content || delta.reasoning
            reasoningContent += reasoning
            res.write(`data: ${JSON.stringify({ type: 'reasoning', content: reasoning })}\n\n`)
          }
        } catch (e) {
          // 半截 JSON，跳过
        }
      }
    }

    // 8. 存数据库
    const finalReply = aiReply.trim() || '(他想了很久，但这次没能说完)'
    await supabase.from('messages').insert({
      session_id,
      role: 'assistant',
      content: finalReply,
      reasoning_content: reasoningContent || null
    })

    // 9. 检查记忆压缩
    const allMessages = [...recentMessages,
      { id: Date.now(), role: 'assistant', content: finalReply }
    ]
    const compressResult = await checkAndCompress(session_id, allMessages, settings)

    // 10. 发送结束信号（带上模型名和压缩状态）
    res.write(`data: ${JSON.stringify({
      type: 'done',
      model: usedModel,
      compressed: compressResult.compressed
    })}\n\n`)
    res.end()

  } catch (err) {
    console.error('❌ 流式对话错误:', err)
    sendSSEError(err.message || '大模型好像有点神游了，连接中断了。')
  }
}

/**
 * 普通对话处理（保留原逻辑，向后兼容）
 */
async function handleNormalChat(req, res) {
  try {
    const { session_id, message, model } = req.body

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

    const recentMessages = historyMessages.slice(-maxRounds * 2)

    // 4. 获取记忆摘要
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
}

/**
 * 获取可用模型列表
 */
router.get('/models', (req, res) => {
  res.json({
    models: [
      { id: 'anthropic/claude-sonnet-4.5', name: 'Claude Sonnet 4.5 (推荐)' },
      { id: 'anthropic/claude-haiku-4.5', name: 'Claude Haiku 4.5 (快速)' },
      { id: 'anthropic/claude-opus-4.5', name: 'Claude Opus 4.5 (最强)' },
      { id: 'deepseek-ai/DeepSeek-V3', name: 'DeepSeek V3' }
    ]
  })
})

export default router
