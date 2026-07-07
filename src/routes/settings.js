import { Router } from 'express'
import { supabase } from '../supabase.js'

const router = Router()

// 获取当前设置
router.get('/', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('settings')
      .select('*')
      .eq('session_id', 'global')
      .single()

    if (error) {
      // 如果没有设置记录，创建一个默认的
      if (error.code === 'PGRST116') {
        const { data: newData, error: insertError } = await supabase
          .from('settings')
          .insert({
            session_id: 'global',
            system_prompt: '你是一个温暖、有趣的 AI 伴侣。请用中文回复。',
            temperature: 0.7,
            max_context_rounds: 10,
            max_context_tokens: 8000,
            compress_threshold: 6000,
            compress_keep_rounds: 4,
            max_reply_tokens: 2000
          })
          .select()
          .single()

        if (insertError) throw insertError
        return res.json(newData)
      }
      throw error
    }
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// 更新设置
router.put('/', async (req, res) => {
  try {
    const updates = req.body
    updates.updated_at = new Date().toISOString()

    const { data, error } = await supabase
      .from('settings')
      .update(updates)
      .eq('session_id', 'global')
      .select()
      .single()

    if (error) throw error
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

export default router
