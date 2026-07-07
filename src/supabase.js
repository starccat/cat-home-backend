import { createClient } from '@supabase/supabase-js'
import dotenv from 'dotenv'

dotenv.config()

const supabaseUrl = process.env.SUPABASE_URL
const supabaseKey = process.env.SUPABASE_KEY

if (!supabaseUrl || !supabaseKey) {
  console.error('⚠️ 缺少 Supabase 环境变量，请检查 .env 配置')
}

export const supabase = createClient(supabaseUrl, supabaseKey)
