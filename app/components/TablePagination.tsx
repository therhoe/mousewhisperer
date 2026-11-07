import { Box, InlineStack, Pagination } from "@shopify/polaris";
import { useI18n } from "../utils/i18n";

/** Previous and next under a table that shows one page of its rows at a time. */
export function TablePagination({
  current,
  pageCount,
  onPage,
}: {
  current: number;
  pageCount: number;
  onPage: (page: number) => void;
}) {
  const { t, formatNumber } = useI18n();
  if (pageCount <= 1) return null;
  return (
    <Box padding="300">
      <InlineStack align="center">
        <Pagination
          hasPrevious={current > 0}
          onPrevious={() => onPage(current - 1)}
          hasNext={current + 1 < pageCount}
          onNext={() => onPage(current + 1)}
          label={t("Page {page} of {pages}", {
            page: formatNumber(current + 1),
            pages: formatNumber(pageCount),
          })}
        />
      </InlineStack>
    </Box>
  );
}
