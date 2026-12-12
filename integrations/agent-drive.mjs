// Map the five host operations to connector actions that expose structuredContent.
// Pass a set of already authorized functions. Never pass an OAuth token to the agent.
export function agentDrive(actions) {
  async function call(key, payload) {
    const response = await actions[key](payload);
    if (response?.isError || !response?.structuredContent)
      throw new Error("Drive action did not return a confirmed result.");
    return response.structuredContent;
  }
  return {
    async search(q, pageToken) {
      const result = await call("search", {
        special_filter_query_str: q,
        item_type: "document",
        best_effort_fetch: false,
        ...(pageToken ? { page_token: pageToken } : {}),
      });
      return {
        files: result.results.map((f) => ({
          id: f.id,
          name: f.title,
          mimeType: f.mime_type,
          parents: f.parent_ids,
          url: f.display_url ?? f.url,
        })),
        nextPageToken: result.next_page_token,
        incompleteSearch: result.incomplete_search ?? result.incompleteSearch,
      };
    },
    async create(name, mimeType, folderId) {
      const r = await call("create_file", {
        title: name,
        mime_type: mimeType,
        ...(folderId ? { parent_folder_id: folderId } : {}),
      });
      return { id: r.fileId, name: r.title, url: r.url };
    },
    metadata(id) {
      return call("get_spreadsheet_metadata", { spreadsheet_id: id });
    },
    cells(id, ranges) {
      return call("get_spreadsheet_cells", {
        spreadsheet_id: id,
        ranges,
        cell_fields: "userEnteredValue,dataValidation,chipRuns",
      });
    },
    async batch(id, requests) {
      const r = await call("batch_update_spreadsheet", { spreadsheet_id: id, requests });
      if (r.spreadsheetId !== id) throw new Error("Unconfirmed spreadsheet update.");
    },
  };
}
