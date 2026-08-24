import { useEffect, useMemo, useRef, useState } from "react";
import {
  App,
  Alert,
  Button,
  Card,
  Flex,
  Popconfirm,
  Progress,
  Select,
  Space,
  Tag,
  Typography,
  Upload,
} from "antd";
import {
  CloudUploadOutlined,
  DeleteOutlined,
  FilePdfOutlined,
  InboxOutlined,
} from "@ant-design/icons";
import { uploadDocument } from "../api.js";
import { progressPercent, statusMeta } from "../documentStatus.js";

const { Dragger } = Upload;
const { Text, Title } = Typography;
const MAX_FILE_SIZE = 20 * 1024 * 1024;

function isPdf(file) {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

export default function PdfUploader({
  documents,
  selectedDocument,
  onSelect,
  onUploaded,
  onDelete,
  onDeleteAll,
}) {
  const { message } = App.useApp();
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const uploadControllerRef = useRef(null);

  useEffect(
    () => () => {
      uploadControllerRef.current?.abort();
    },
    [],
  );

  const documentOptions = useMemo(
    () =>
      documents.map((document) => {
        const meta = statusMeta(document.status);
        return {
          value: document.id,
          label: (
            <span className="document-option">
              <span className="document-option-name">{document.filename}</span>
              <Tag color={meta.color}>{meta.label}</Tag>
            </span>
          ),
        };
      }),
    [documents],
  );

  const beforeUpload = (file) => {
    if (!isPdf(file)) {
      message.error("只能上传 PDF 文件。");
      return Upload.LIST_IGNORE;
    }
    if (file.size > MAX_FILE_SIZE) {
      message.error("PDF 文件不能超过 20 MB。");
      return Upload.LIST_IGNORE;
    }
    return true;
  };

  const customRequest = ({ file, onError, onProgress, onSuccess }) => {
    const controller = new AbortController();
    uploadControllerRef.current = controller;
    setUploading(true);
    setUploadProgress(0);

    uploadDocument(file, {
      signal: controller.signal,
      onProgress: (percent) => {
        setUploadProgress(percent);
        onProgress?.({ percent });
      },
    })
      .then((payload) => {
        if (!payload?.document) {
          throw new Error("服务器未返回文档信息。");
        }
        setUploadProgress(100);
        onSuccess?.(payload, file);
        onUploaded(payload.document);
        message.success("PDF 上传完成，正在构建检索索引。");
      })
      .catch((error) => {
        onError?.(error);
        if (error?.name !== "AbortError") {
          message.error(error?.message || "PDF 上传失败。");
        }
      })
      .finally(() => {
        uploadControllerRef.current = null;
        setUploading(false);
      });

    return {
      abort() {
        controller.abort();
      },
    };
  };

  const selectedMeta = statusMeta(selectedDocument?.status);
  const ingestionProgress = progressPercent(selectedDocument?.progress);
  const ingestionError =
    typeof selectedDocument?.error === "string"
      ? selectedDocument.error
      : selectedDocument?.error?.message;

  return (
    <Card className="upload-card" bordered={false}>
      <div className="section-heading">
        <div>
          <Text className="eyebrow">DOCUMENT</Text>
          <Title level={3}>上传并索引 PDF</Title>
          <Text type="secondary">
            文档会经过解析、递归分块和向量化，索引就绪后即可开始提问。
          </Text>
        </div>
        <FilePdfOutlined className="section-icon" aria-hidden="true" />
      </div>

      <Dragger
        accept=".pdf,application/pdf"
        beforeUpload={beforeUpload}
        customRequest={customRequest}
        disabled={uploading}
        maxCount={1}
        multiple={false}
        showUploadList={false}
        className="pdf-dragger"
      >
        <p className="ant-upload-drag-icon">
          {uploading ? <CloudUploadOutlined /> : <InboxOutlined />}
        </p>
        <p className="ant-upload-text">
          {uploading ? "正在上传 PDF…" : "点击或拖拽 PDF 到这里上传"}
        </p>
        <p className="ant-upload-hint">仅支持单个 PDF，文件大小不超过 20 MB</p>
        {uploading && (
          <Progress
            className="upload-transfer-progress"
            percent={uploadProgress}
            size="small"
            status="active"
          />
        )}
      </Dragger>

      {documents.length > 0 && (
        <div className="document-control">
          <Flex className="document-picker-row" align="center" gap={12} wrap="wrap">
            <Select
              aria-label="选择当前文档"
              className="document-select"
              options={documentOptions}
              placeholder="选择一个 PDF 文档"
              value={selectedDocument?.id}
              onChange={onSelect}
              optionLabelProp="label"
            />
            <Space>
              <Popconfirm
                title="删除当前文档？"
                description="文档向量和相关会话将被清除。"
                okText="删除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                disabled={!selectedDocument}
                onConfirm={() => onDelete(selectedDocument.id)}
              >
                <Button
                  danger
                  icon={<DeleteOutlined />}
                  disabled={!selectedDocument}
                >
                  删除当前
                </Button>
              </Popconfirm>
              <Popconfirm
                title="清空全部文档？"
                description="此操作会清空内存中的全部索引。"
                okText="全部清空"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={onDeleteAll}
              >
                <Button type="text" danger>
                  清空全部
                </Button>
              </Popconfirm>
            </Space>
          </Flex>

          {selectedDocument && (
            <div className="ingestion-status" aria-live="polite">
              <Flex justify="space-between" align="center" gap={12} wrap="wrap">
                <Space size={8}>
                  <Tag color={selectedMeta.color}>{selectedMeta.label}</Tag>
                  <Text ellipsis={{ tooltip: selectedDocument.filename }}>
                    {selectedDocument.filename}
                  </Text>
                </Space>
                {selectedDocument.status === "ready" && (
                  <Text type="secondary">
                    {selectedDocument.chunkCount || 0} 个文档片段
                  </Text>
                )}
              </Flex>
              <Progress
                percent={ingestionProgress}
                status={
                  selectedDocument.status === "failed"
                    ? "exception"
                    : selectedDocument.status === "ready"
                      ? "success"
                      : "active"
                }
                strokeColor={{ from: "#6558d3", to: "#8b7cf6" }}
              />
              {ingestionError && (
                <Alert
                  message="文档处理失败"
                  description={ingestionError}
                  type="error"
                  showIcon
                />
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
