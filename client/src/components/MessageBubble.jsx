import { useMemo, useState } from "react";
import { Collapse, Flex, Tag, Typography } from "antd";
import { LoadingOutlined, RobotOutlined, UserOutlined } from "@ant-design/icons";

const { Paragraph, Text } = Typography;

function sourceKey(source, index) {
  return String(source.id ?? `source-${index}`);
}

function pageLabel(pageNumber) {
  return pageNumber ? `第 ${pageNumber} 页` : "页码未知";
}

function scoreLabel(score) {
  const value = Number(score);
  return Number.isFinite(value) ? `相似度 ${value.toFixed(3)}` : null;
}

export default function MessageBubble({ message }) {
  const [expandedSources, setExpandedSources] = useState([]);
  const isUser = message.role === "user";
  const sources = useMemo(
    () => (Array.isArray(message.sources) ? message.sources : []),
    [message.sources],
  );

  const collapseItems = useMemo(
    () =>
      sources.map((source, index) => {
        const similarity = scoreLabel(source.score);
        return {
          key: sourceKey(source, index),
          label: (
            <Flex gap={8} align="center" wrap="wrap">
              <Text strong>[{index + 1}] {pageLabel(source.pageNumber)}</Text>
              {similarity && <Text type="secondary">{similarity}</Text>}
            </Flex>
          ),
          children: (
            <Paragraph className="source-content" copyable={{ text: source.content }}>
              {source.content || "该引用没有可显示的原文。"}
            </Paragraph>
          ),
        };
      }),
    [sources],
  );

  const toggleSource = (key) => {
    setExpandedSources((current) =>
      current.includes(key)
        ? current.filter((item) => item !== key)
        : [...current, key],
    );
  };

  return (
    <div className={`message-row ${isUser ? "message-row-user" : "message-row-assistant"}`}>
      <div className={`message-avatar ${isUser ? "user-avatar" : "assistant-avatar"}`}>
        {isUser ? <UserOutlined /> : <RobotOutlined />}
      </div>
      <div className={`message-bubble ${isUser ? "user-bubble" : "assistant-bubble"}`}>
        <div className="message-content">
          {message.content || (message.status === "streaming" ? "正在检索文档并生成回答" : "")}
          {message.status === "streaming" && <LoadingOutlined className="streaming-icon" />}
        </div>

        {!isUser && message.rewrittenQuestion && (
          <Text className="rewritten-question" type="secondary">
            检索问题：{message.rewrittenQuestion}
          </Text>
        )}

        {!isUser && message.contextTruncated && (
          <Text className="context-truncated" type="warning">
            检索上下文已按预算裁剪
            {Number.isFinite(Number(message.contextTokens))
              ? `（${Number(message.contextTokens)} tokens）`
              : ""}
          </Text>
        )}

        {!isUser && sources.length > 0 && (
          <div className="citation-area">
            <Text className="citation-title" type="secondary">
              引用来源
            </Text>
            <Flex gap={[6, 6]} wrap="wrap" className="citation-tags">
              {sources.map((source, index) => {
                const key = sourceKey(source, index);
                return (
                  <Tag.CheckableTag
                    key={key}
                    checked={expandedSources.includes(key)}
                    onChange={() => toggleSource(key)}
                  >
                    [{index + 1}] {pageLabel(source.pageNumber)}
                  </Tag.CheckableTag>
                );
              })}
            </Flex>
            <Collapse
              className="source-collapse"
              ghost
              size="small"
              activeKey={expandedSources}
              items={collapseItems}
              onChange={(keys) => setExpandedSources(Array.isArray(keys) ? keys : [keys])}
            />
          </div>
        )}

        {message.status === "error" && (
          <Text className="message-state-text" type="danger">
            回答生成失败，请重试。
          </Text>
        )}
        {message.status === "stopped" && (
          <Text className="message-state-text" type="secondary">
            已停止生成
          </Text>
        )}
      </div>
    </div>
  );
}
