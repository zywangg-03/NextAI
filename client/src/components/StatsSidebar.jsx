import { Button, Card, Col, Progress, Row, Skeleton, Statistic, Typography } from "antd";
import {
  DatabaseOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";

const { Text, Title } = Typography;

function numeric(value) {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
}

function hitRatePercent(value) {
  const result = numeric(value);
  return Math.max(0, Math.min(100, result <= 1 ? result * 100 : result));
}

export default function StatsSidebar({ stats, loading, onRefresh }) {
  const documents = stats?.documents || {};
  const vectors = stats?.vectors || {};
  const cache = stats?.embeddingCache || {};
  const hitRate = hitRatePercent(cache.hitRate);
  const cacheSize = numeric(cache.size);
  const cacheMaxSize = numeric(cache.maxSize);
  const cacheUsage = cacheMaxSize > 0 ? Math.min(100, (cacheSize / cacheMaxSize) * 100) : 0;

  return (
    <div className="stats-panel">
      <div className="stats-heading">
        <div>
          <Text className="eyebrow">RUNTIME</Text>
          <Title level={4}>实时统计</Title>
        </div>
        <Button
          type="text"
          shape="circle"
          aria-label="刷新统计"
          icon={<ReloadOutlined spin={loading} />}
          onClick={onRefresh}
        />
      </div>

      {loading && !stats ? (
        <Skeleton active paragraph={{ rows: 8 }} />
      ) : (
        <>
          <Card className="metric-card primary-metric" bordered={false}>
            <Statistic
              title="向量总数"
              value={numeric(vectors.count)}
              prefix={<DatabaseOutlined />}
            />
            <Text type="secondary">当前进程内存中的可检索片段</Text>
          </Card>

          <Row gutter={[12, 12]}>
            <Col span={12}>
              <Card className="metric-card" bordered={false}>
                <Statistic title="就绪文档" value={numeric(documents.ready)} />
                <Text type="secondary">共 {numeric(documents.total)} 份</Text>
              </Card>
            </Col>
            <Col span={12}>
              <Card className="metric-card" bordered={false}>
                <Statistic
                  title="缓存命中率"
                  value={hitRate}
                  precision={1}
                  suffix="%"
                />
                <Text type="secondary">{numeric(cache.hits)} 次命中</Text>
              </Card>
            </Col>
          </Row>

          <Card className="metric-card cache-card" bordered={false}>
            <div className="cache-card-title">
              <ThunderboltOutlined />
              <Text strong>Embedding 缓存</Text>
            </div>
            <Progress
              percent={Number(cacheUsage.toFixed(1))}
              showInfo={false}
              strokeColor="#18a999"
            />
            <div className="metric-line">
              <Text type="secondary">缓存条目</Text>
              <Text>{cacheSize} / {cacheMaxSize || "—"}</Text>
            </div>
            <div className="metric-line">
              <Text type="secondary">缓存查找</Text>
              <Text>{numeric(cache.requests)}</Text>
            </div>
            <div className="metric-line">
              <Text type="secondary">缓存未命中</Text>
              <Text>{numeric(cache.misses)}</Text>
            </div>
            <div className="metric-line">
              <Text type="secondary">API 调用</Text>
              <Text>{numeric(cache.apiCalls)}</Text>
            </div>
            <div className="metric-line saved-call-line">
              <Text>避免 API 调用</Text>
              <Text strong>{numeric(cache.savedCalls)}</Text>
            </div>
          </Card>

          <Text className="stats-note" type="secondary">
            数据仅保存在当前服务进程内，服务重启后会重置。
          </Text>
        </>
      )}
    </div>
  );
}
