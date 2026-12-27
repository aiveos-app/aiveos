import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { MAX_IMAGES, prepareImage, type PreparedImage } from '../../lib/image'
import { startDictation, type Dictation } from '../../lib/speech'
import type { ModelPickerPanel } from './modelPickerUtils'

export function useComposerMedia({
  text,
  setText,
  images,
  setImages,
  visible,
  setToolsOpen,
  setOpenSelect,
}: {
  text: string
  setText: Dispatch<SetStateAction<string>>
  images: PreparedImage[]
  setImages: Dispatch<SetStateAction<PreparedImage[]>>
  visible: boolean
  setToolsOpen: Dispatch<SetStateAction<boolean>>
  setOpenSelect: Dispatch<SetStateAction<'permission' | ModelPickerPanel | null>>
}) {
  const [imageError, setImageError] = useState<string | null>(null)
  const [dropping, setDropping] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [dictating, setDictating] = useState(false)
  const [speechError, setSpeechError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const dictationRef = useRef<Dictation | null>(null)
  const dictationBaseRef = useRef('')

  useEffect(() => () => dictationRef.current?.stop(), [])
  useEffect(() => {
    if (visible) return
    setToolsOpen(false)
    setOpenSelect(null)
    dictationRef.current?.stop()
    dictationRef.current = null
    setDictating(false)
  }, [visible, setToolsOpen, setOpenSelect])

  async function addImages(files: Iterable<File>): Promise<void> {
    const incoming = [...files].filter((file) => file.type.startsWith('image/'))
    if (incoming.length === 0) return
    setPreparing(true)
    setImageError(null)
    const room = Math.max(0, MAX_IMAGES - images.length)
    const accepted = incoming.slice(0, room)
    let failure: string | null = null
    try {
      for (const file of accepted) {
        try {
          const ready = await prepareImage(file)
          setImages((current) => [...current, ready])
        } catch (err) {
          failure = (err as Error).message
        }
      }
      if (accepted.length < incoming.length) failure = `最多只能发 ${MAX_IMAGES} 张图片`
      setImageError(failure)
      setToolsOpen(false)
    } finally {
      setPreparing(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  function stopDictation() {
    dictationRef.current?.stop()
    dictationRef.current = null
    setDictating(false)
  }

  function toggleDictation() {
    if (dictating) {
      stopDictation()
      return
    }
    setSpeechError(null)
    setToolsOpen(false)
    dictationBaseRef.current = text ? `${text.trimEnd()} ` : ''
    setDictating(true)
    dictationRef.current = startDictation(
      (transcript, isFinal) => {
        setText(dictationBaseRef.current + transcript)
        if (isFinal) dictationBaseRef.current += transcript
      },
      (message) => {
        setSpeechError(message)
        setDictating(false)
        dictationRef.current = null
      },
    )
  }

  return {
    fileRef,
    imageError,
    speechError,
    dropping,
    setDropping,
    preparing,
    addImages,
    toggleDictation,
    stopDictation,
  }
}
