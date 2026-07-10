import { supabase } from '../supabase.js'
import dotenv from 'dotenv'

dotenv.config()

const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY
const DEEPSEEK_API_BASE = process.env.DEEPSEEK_API_BASE || 'https://api.deepseek.com/v1'
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-chat'

/**
 * 估算文本的 token 数量（粗略估算：中文约 1.5 字/token，英文约 4 字符/token）
 */
export function estimateTokens(text) {
  if (!text) return 0
  // 简单估算：按字符数 / 2.5 来近似
  return Math.ceil(text.length / 2.5)
}

/**
 * 调用 DeepSeek 将旧对话压缩成摘要
 */
async function compressMessages(messages) {
  const conversationText = messages
    .map(m => `${m.role === 'user' ? '用户' : 'AI'}: ${m.content}`)
    .join('\n\n')

  const response = await fetch(`${DEEPSEEK_API_BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${DEEPSEEK_API_KEY}`
    },
    body: JSON.stringify({
      model: DEEPSEEK_MODEL,
      messages: [
        {
          role: 'system',
          content: '你是一个对话摘要助手。请将以下对话内容压缩成一段简洁的摘要。\n\n【严格规则】\n1. 只记录用户和AI实际说过的话，绝不要推断、猜测或脑补任何一方没有明确表达过的内容。\n2. 不要添加"似乎""可能""暗示"等推测性词语。\n3. 如果不确定某句话是谁说的，就不要写进摘要。\n4. 保留：关键事实、用户明确表达的偏好、重要的决定。\n5. 【特别重要】必须保留用户的个人信息：名字/昵称、性别、职业、年龄、喜好、重要日期等，如果对话中出现过就一定要写进摘要。\n6. 用第三人称书写，便于 AI 快速理解之前的对话背景。\n7. 只输出摘要内容，不要加其他说明。'
        },
        {
          role: 'user',
          content: conversationText
        }
      ],
      temperature: 0.3,
      max_tokens: 1000
    })
  })

  if (!response.ok) {
    const errText = await response.text()
    throw new Error(`压缩模型调用失败: ${response.status} ${errText}`)
  }

  const data = await response.json()
  return data.choices[0].message.content
}

/**
 * 检查并执行记忆压缩
 * @param {string} sessionId - 会话 ID
 * @param {Array} allMessages - 当前会话的所有可见消息
 * @param {object} settings - 系统设置
 * @returns {object} - { compressed: boolean, summary: string }
 */
export async function checkAndCompress(sessionId, allMessages, settings) {
  const threshold = settings.compress_threshold || 2000
  const keepRounds = settings.compress_keep_rounds || 4

  // 计算当前上下文的 token 总量
  const totalTokens = allMessages.reduce((sum, m) => sum + estimateTokens(m.content), 0)

  if (totalTokens < threshold) {
    return { compressed: false }
  }

  // 需要压缩的消息 = 除最近 keepRounds*2 条（一问一答算一轮）之外的所有消息
  const messagesToCompress = allMessages.slice(0, allMessages.length - keepRounds * 2)

  if (messagesToCompress.length < 2) {
    return { compressed: false }
  }

  try {
    // 调用 DeepSeek 压缩
    const summary = await compressMessages(messagesToCompress)

    // 保存摘要到 memories 表
    const { error: memError } = await supabase
      .from('memories')
      .insert({
        session_id: 'global',
        summary,
        timestamp: new Date().toISOString(),
        conversation_id: String(sessionId)
      })

    if (memError) throw memError

    // 将被压缩的消息标记为不可见
    const messageIds = messagesToCompress.map(m => m.id)
    for (const id of messageIds) {
      await supabase
        .from('messages')
        .update({ visible: false })
        .eq('id', id)
    }

    console.log(`✅ 记忆压缩完成: 压缩了 ${messageIds.length} 条消息`)

    return { compressed: true, summary }
  } catch (err) {
    console.error('❌ 记忆压缩失败:', err.message)
    return { compressed: false, error: err.message }
  }
}

/**
 * 获取全局记忆摘要
 */
export async function getMemorySummary() {
  const { data, error } = await supabase
    .from('memories')
    .select('summary')
    .eq('session_id', 'global')
    .order('timestamp', { ascending: false })
    .limit(5)

  if (error || !data || data.length === 0) return null
  return data.map(m => m.summary).join('\n\n---\n\n')
}
