import { Router } from 'express'
import { supabase } from '../supabase.js'

const router = Router()

// 获取某个会话的历史消息（只返回可见消息）
router.get('/:sessionId', async (req, res) => {
  try {
    const { sessionId } = req.params
    const { data, error } = await supabase
      .from('messages')
      .select('*')
      .eq('session_id', sessionId)
      .eq('visible', true)
      .order('created_at', { ascending: true })

    if (error) throw error
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// 保存一条新消息
router.post('/', async (req, res) => {
  try {
    const { session_id, role, content, reasoning_content } = req.body
    const { data, error } = await supabase
      .from('messages')
      .insert({
        session_id,
        role,
        content,
        reasoning_content: reasoning_content || null
      })
      .select()
      .single()

    if (error) throw error

    // 更新会话的最后更新时间
    await supabase
      .from('sessions')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', session_id)

    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// 标记消息为不可见（记忆压缩时使用）
router.put('/:id/hide', async (req, res) => {
  try {
    const { id } = req.params
    const { error } = await supabase
      .from('messages')
      .update({ visible: false })
      .eq('id', id)

    if (error) throw error
    res.json({ success: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

export default router
