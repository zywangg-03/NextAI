import { useEffect, useMemo, useRef, useState } from "react";
import { App, Alert, Button, Card, Empty, Input, Space, Typography } from "antd";
import {
  DeleteOutlined,
  SendOutlined,
  StopOutlined,
} from "@ant-design/icons";
import { createChatStream } from "../api.js";
import MessageBubble from "./MessageBubble.jsx";

const { Text, Title } = Typography;

function createId(prefix) {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid || `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function availability(document) {
  if (!document) {
    return { canAsk: false, text: "请先上传或选择一个 PDF 文档。", type: "info" };
  }
  if (document.status === "failed") {
    return { canAsk: false, text: "当前文档处理失败，请删除后重新上传。", type: "error" };
  }
  if (document.status !== "ready") {
    return { canAsk: false, text: "文档索引仍在构建，完成后即可提问。", type: "warning" };
  }
  return { canAsk: true, text: "索引已就绪，回答将严格依据当前文档。", type: "success" };
}

export default function ChatPanel({ document, onConversationComplete }) {
  const { message: toast } = App.useApp();
  const [messages, setMessages] = useState([]);
  const [question, setQuestion] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [sessionId, setSessionId] = useState(() => createId("session"));
  const streamRef = useRef(null);
  const listRef = useRef(null);
  const state = useMemo(() => availability(document), [document]);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages]);

  useEffect(
    () => () => {
      streamRef.current?.close();
    },
    [],
  );

  const updateMessage = (id, updater) => {
    setMessages((current) =>
      current.map((item) => (item.id === id ? updater(item) : item)),
    );
  };

  const stopStreaming = () => {
    streamRef.current?.close();
    streamRef.current = null;
    setStreaming(false);
    setMessages((current) =>
      current.map((item) =>
        item.status === "streaming" ? { ...item, status: "stopped" } : item,
      ),
    );
  };

  const resetConversation = () => {
    if (streaming) stopStreaming();
    setMessages([]);
    setQuestion("");
    setSessionId(createId("session"));
  };

  const submitQuestion = () => {
    const trimmedQuestion = question.trim();
    if (!trimmedQuestion || !state.canAsk || streaming) return;

    const userMessage = {
      id: createId("message"),
      role: "user",
      content: trimmedQuestion,
      status: "done",
    };
    const assistantId = createId("message");
    const assistantMessage = {
      id: assistantId,
      role: "assistant",
      content: "",
      sources: [],
      rewrittenQuestion: "",
      contextTokens: null,
      contextTruncated: false,
      status: "streaming",
    };

    setMessages((current) => [...current, userMessage, assistantMessage]);
    setQuestion("");
    setStreaming(true);

    streamRef.current = createChatStream({
      documentId: document.id,
      sessionId,
      question: trimmedQuestion,
      onSources: ({ rewrittenQuestion, sources, contextTokens, contextTruncated }) => {
        updateMessage(assistantId, (current) => ({
          ...current,
          rewrittenQuestion,
          sources,
          contextTokens,
          contextTruncated,
        }));
      },
      onToken: (token) => {
        updateMessage(assistantId, (current) => ({
          ...current,
          content: current.content + token,
        }));
      },
      onDone: (payload) => {
        streamRef.current = null;
        setStreaming(false);
        if (payload?.sessionId) setSessionId(payload.sessionId);
        updateMessage(assistantId, (current) => ({
          ...current,
          content: current.content || "文档中未返回可显示的回答。",
          status: "done",
        }));
        onConversationComplete?.();
      },
      onError: (error) => {
        streamRef.current = null;
        setStreaming(false);
        updateMessage(assistantId, (current) => ({
          ...current,
          content: current.content || error.message,
          status: "error",
        }));
        toast.error(error.message || "回答生成失败。");
      },
    });
  };

  const handlePressEnter = (event) => {
    if (event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submitQuestion();
  };

  return (
    <Card className="chat-card" bordered={false}>
      <div className="chat-heading">
        <div className="chat-title-block">
          <Text className="eyebrow">CHAT</Text>
          <Title level={3}>与文档对话</Title>
          <Text type="secondary" ellipsis={{ tooltip: document?.filename }}>
            {document?.filename || "尚未选择文档"}
          </Text>
        </div>
        <Button
          type="text"
          icon={<DeleteOutlined />}
          disabled={messages.length === 0}
          onClick={resetConversation}
        >
          新对话
        </Button>
      </div>

      <Alert
        className="chat-availability"
        message={state.text}
        type={state.type}
        showIcon
      />

      <div className="message-list" ref={listRef} aria-live="polite">
        {messages.length === 0 ? (
          <Empty
            className="chat-empty"
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              state.canAsk
                ? "试着询问文档的核心观点、数据或结论"
                : "文档就绪后，对话会在这里开始"
            }
          />
        ) : (
          messages.map((item) => <MessageBubble key={item.id} message={item} />)
        )}
      </div>

      <div className="composer">
        <Input.TextArea
          aria-label="输入文档问题"
          autoSize={{ minRows: 1, maxRows: 5 }}
          disabled={!state.canAsk || streaming}
          maxLength={2000}
          placeholder={state.canAsk ? "输入问题，Enter 发送，Shift + Enter 换行" : "等待文档索引完成…"}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          onPressEnter={handlePressEnter}
        />
        <Space>
          {streaming && (
            <Button icon={<StopOutlined />} onClick={stopStreaming}>
              停止
            </Button>
          )}
          <Button
            type="primary"
            icon={<SendOutlined />}
            disabled={!state.canAsk || streaming || !question.trim()}
            onClick={submitQuestion}
          >
            发送
          </Button>
        </Space>
      </div>
    </Card>
  );
}
