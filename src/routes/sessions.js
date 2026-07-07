import { Router } from 'express'
import { supabase } from '../supabase.js'

const router = Router()

// 获取所有会话
router.get('/', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('sessions')
      .select('*')
      .order('updated_at', { ascending: false })

    if (error) throw error
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// 创建新会话
router.post('/', async (req, res) => {
  try {
    const { name } = req.body
    const { data, error } = await supabase
      .from('sessions')
      .insert({ name: name || '新对话' })
      .select()
      .single()

    if (error) throw error
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// 重命名会话
router.put('/:id', async (req, res) => {
  try {
    const { id } = req.params
    const { name } = req.body
    const { data, error } = await supabase
      .from('sessions')
      .update({ name, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select()
      .single()

    if (error) throw error
    res.json(data)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// 删除会话（同时清理该会话下的所有消息）
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params
    // 先删除该会话下的所有消息
    await supabase.from('messages').delete().eq('session_id', id)
    // 再删除会话本身
    const { error } = await supabase.from('sessions').delete().eq('id', id)
    if (error) throw error
    res.json({ success: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

export default router
