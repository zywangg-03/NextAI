import { useCallback, useEffect, useMemo, useState } from "react";
import { App as AntApp, Layout, Typography } from "antd";
import { FileSearchOutlined } from "@ant-design/icons";
import {
  deleteAllDocuments,
  deleteDocument,
  getDocument,
  getStats,
  listDocuments,
} from "./api.js";
import { isDocumentPending } from "./documentStatus.js";
import PdfUploader from "./components/PdfUploader.jsx";
import ChatPanel from "./components/ChatPanel.jsx";
import StatsSidebar from "./components/StatsSidebar.jsx";

const { Header, Content, Sider } = Layout;
const { Text, Title } = Typography;

function newestFirst(left, right) {
  return new Date(right.createdAt || 0).getTime() - new Date(left.createdAt || 0).getTime();
}

function upsertDocument(documents, nextDocument) {
  if (!nextDocument?.id) return documents;
  const exists = documents.some((item) => item.id === nextDocument.id);
  const nextDocuments = exists
    ? documents.map((item) => (item.id === nextDocument.id ? nextDocument : item))
    : [nextDocument, ...documents];
  return [...nextDocuments].sort(newestFirst);
}

export default function App() {
  const { message } = AntApp.useApp();
  const [documents, setDocuments] = useState([]);
  const [selectedDocumentId, setSelectedDocumentId] = useState(null);
  const [documentsLoading, setDocumentsLoading] = useState(true);
  const [stats, setStats] = useState(null);
  const [statsLoading, setStatsLoading] = useState(true);

  const selectedDocument = useMemo(
    () =>
      documents.find((document) => document.id === selectedDocumentId) ||
      documents.find((document) => document.status === "ready") ||
      documents[0] ||
      null,
    [documents, selectedDocumentId],
  );

  const refreshStats = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) setStatsLoading(true);
      try {
        setStats(await getStats());
      } catch (error) {
        if (!silent) message.error(error.message || "统计信息加载失败。");
      } finally {
        if (!silent) setStatsLoading(false);
      }
    },
    [message],
  );

  const refreshDocuments = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) setDocumentsLoading(true);
      try {
        const nextDocuments = (await listDocuments()).sort(newestFirst);
        setDocuments(nextDocuments);
      } catch (error) {
        if (!silent) message.error(error.message || "文档列表加载失败。");
      } finally {
        if (!silent) setDocumentsLoading(false);
      }
    },
    [message],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refreshDocuments();
      void refreshStats();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [refreshDocuments, refreshStats]);

  const pendingDocumentIds = useMemo(
    () => documents.filter(isDocumentPending).map((document) => document.id),
    [documents],
  );
  const pendingDocumentKey = pendingDocumentIds.join(",");

  useEffect(() => {
    if (!pendingDocumentKey) return undefined;
    const ids = pendingDocumentKey.split(",").filter(Boolean);
    let cancelled = false;

    const poll = async () => {
      const results = await Promise.allSettled(ids.map((id) => getDocument(id)));
      if (cancelled) return;

      const refreshedDocuments = results
        .filter((result) => result.status === "fulfilled" && result.value)
        .map((result) => result.value);
      const reachedTerminalState = refreshedDocuments.some(
        (document) => !isDocumentPending(document),
      );
      setDocuments((current) => {
        let nextDocuments = current;
        refreshedDocuments.forEach((document) => {
          nextDocuments = upsertDocument(nextDocuments, document);
        });
        return nextDocuments;
      });

      if (reachedTerminalState) refreshStats({ silent: true });
    };

    poll();
    const interval = window.setInterval(poll, 1200);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [pendingDocumentKey, refreshStats]);

  useEffect(() => {
    const interval = window.setInterval(() => refreshStats({ silent: true }), 10000);
    return () => window.clearInterval(interval);
  }, [refreshStats]);

  const handleUploaded = (document) => {
    setDocuments((current) => upsertDocument(current, document));
    setSelectedDocumentId(document.id);
    refreshStats({ silent: true });
  };

  const handleDelete = async (documentId) => {
    try {
      await deleteDocument(documentId);
      setDocuments((current) => current.filter((document) => document.id !== documentId));
      message.success("文档及其索引已删除。");
      refreshStats({ silent: true });
    } catch (error) {
      message.error(error.message || "删除文档失败。");
    }
  };

  const handleDeleteAll = async () => {
    try {
      await deleteAllDocuments();
      setDocuments([]);
      setSelectedDocumentId(null);
      message.success("全部文档已清空。");
      refreshStats({ silent: true });
    } catch (error) {
      message.error(error.message || "清空文档失败。");
    }
  };

  return (
    <Layout className="app-shell">
      <Header className="app-header">
        <div className="brand">
          <div className="brand-mark">
            <FileSearchOutlined />
          </div>
          <div>
            <Title level={2}>NextAI</Title>
            <Text>Retrieval-Augmented PDF Question Answering</Text>
          </div>
        </div>
        <div className="header-status">
          <span className="status-dot" />
          <Text>内存向量检索服务</Text>
        </div>
      </Header>

      <Layout className="workspace-layout">
        <Content className="main-column" aria-busy={documentsLoading}>
          <PdfUploader
            documents={documents}
            selectedDocument={selectedDocument}
            onSelect={setSelectedDocumentId}
            onUploaded={handleUploaded}
            onDelete={handleDelete}
            onDeleteAll={handleDeleteAll}
          />
          <ChatPanel
            key={selectedDocument?.id || "empty-document"}
            document={selectedDocument}
            onConversationComplete={() => refreshStats({ silent: true })}
          />
        </Content>

        <Sider width={290} className="stats-sider" theme="light">
          <StatsSidebar
            stats={stats}
            loading={statsLoading}
            onRefresh={() => refreshStats()}
          />
        </Sider>
      </Layout>
    </Layout>
  );
}
